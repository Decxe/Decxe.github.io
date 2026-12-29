/* ==========================================================================
   絮帧 · 主控应用逻辑
   集成：云端/本机双模账号认证、跨设备项目云同步、撤销/重做、高清封面导出、
   动态导图 + Nano Banana 0.5K 省额度生图 + 8 种真人感配音 MP4 导出
   ========================================================================== */

(function (ns) {
  'use strict';

  const API_STORAGE_KEY = 'mcp_studio_api_v2';

  const TPL = ns.TEMPLATES;
  const cloud = ns.Cloud;
  const auth = new ns.AuthManager();
  const audioEngine = new ns.AudioEngine();
  const aiImageEngine = new ns.AIImageEngine();
  const renderer = new ns.VideoRenderer();

  function loadApiConfig() {
    const cloudOn = !!(cloud && cloud.enabled);
    const defaults = {
      geminiKey: '',
      geminiTtsModel: 'gemini-3.8-flash-lite-tts',
      geminiImgModel: 'gemini-3.1-flash-image-preview',
      imgProvider: cloudOn ? 'cloud' : 'pollinations',
      imgEndpoint: '',
      imgModel: cloudOn ? 'gemini-3.1-flash-image-preview' : '',
      imgKey: '',
      ttsProvider: cloudOn ? 'cloud-proxy' : 'gemini',
      ttsEndpoint: '',
      ttsModel: 'gemini-3.8-flash-lite-tts',
      ttsKey: '',
      ttsVoiceOverride: '',
      llmEndpoint: 'https://api.siliconflow.cn/v1/chat/completions',
      llmModel: 'Qwen/Qwen2.5-7B-Instruct',
      llmKey: ''
    };
    try {
      const raw = localStorage.getItem(API_STORAGE_KEY);
      if (raw) return { ...defaults, ...JSON.parse(raw) };
    } catch (e) { /* ignore */ }
    return defaults;
  }

  function hasCloudTtsReady(cfg) {
    if (cloud && cloud.enabled) return true;
    const c = cfg || {};
    if ((c.ttsProvider === 'gemini' || !c.ttsProvider) && (c.geminiKey || c.ttsKey)) return true;
    return !!c.ttsKey;
  }

  function createDefaultState(projectName, watermarkNick) {
    const t = TPL.SCRIPT_TEMPLATES['infographic-demo'];
    const scenes = TPL.smartSplitScript(t.script, 1.02);
    const apiCfg = loadApiConfig();
    const defaultTtsMode = hasCloudTtsReady(apiCfg) ? 'cloud' : 'browser';
    return {
      projectId: 'proj_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      projectName: projectName || '新建讲解短片',
      activeTemplate: 'infographic-demo',
      renderMode: t.renderMode || 'infographic',
      fullScript: t.script,
      scenes,
      infographicOverrides: [],
      infographicDeck: TPL.buildInfographicDeck(scenes),
      activeSceneIdx: 0,

      imageStyleId: 'cinematic',
      imageResolution: '0.5K',
      consistencyAnchor: t.consistencyAnchor || '',

      ttsMode: defaultTtsMode,
      voiceId: t.voiceId,
      sysVoiceOverride: 'auto',
      voiceRate: 1.02,
      voicePitch: 1.0,
      voiceVolume: 100,
      bgmId: t.bgmId,
      bgmVolume: 35,
      bgmDucking: true,

      ratio: t.ratio,
      quality: 720,
      fps: 30,
      themeId: t.theme,
      kenBurns: true,
      scrimOpacity: 36,
      transition: t.transition,
      subtitleStyle: t.subtitleStyle,
      subtitlePosition: 'bottom',
      fontSizePct: 100,

      showHeadline: true,
      headline: t.headline,
      subheadline: t.subheadline,
      showWaveform: true,
      showWatermark: true,
      watermarkText: watermarkNick ? `@${watermarkNick}` : '@絮帧',
      showSafeGuide: false,

      apiConfig: apiCfg
    };
  }

  let state = createDefaultState();

  // 撤销 / 重做历史栈
  const historyUndo = [];
  const historyRedo = [];
  let isApplyingHistory = false;

  // 播放与异步任务状态
  let studioInitialized = false;
  let isGuestMode = false;
  let lastGuestPromptAt = 0;
  let isPlaying = false;
  let currentTime = 0;
  let rafHandle = null;
  let lastPreviewSpokenIdx = -1;
  let liveBgmHandle = null;
  let liveVoiceNode = null;
  let exportAbortCtrl = null;
  let lastExportUrl = null;
  let isMicRecording = false;
  let isBatchGeneratingImages = false;
  let batchGenCancelFlag = false;

  const $ = id => document.getElementById(id);

  const previewCanvas = $('preview-canvas');
  const canvasFrame = $('canvas-frame');
  const stageViewport = $('stage-viewport');

  /* ========================================================================
     通用工具
     ======================================================================== */
  function showToast(msg, type = 'info') {
    const box = $('toast-container');
    const el = document.createElement('div');
    el.className = 'toast ' + type;
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(-6px)';
      el.style.transition = 'all 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 3000);
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getTotalDuration() {
    return state.scenes.reduce((sum, s) => sum + Math.max(0.5, Number(s.duration) || 3), 0);
  }

  function formatTime(sec) {
    const s = Math.max(0, sec);
    const m = Math.floor(s / 60);
    const rem = (s % 60).toFixed(1).padStart(4, '0');
    return `${String(m).padStart(2, '0')}:${rem}`;
  }

  function formatBytes(bytes) {
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function formatRelativeDate(ts) {
    if (!ts) return '刚刚';
    const d = new Date(ts);
    const pad = n => String(n).padStart(2, '0');
    return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  /* ========================================================================
     撤销 / 重做历史管理
     ======================================================================== */
  function snapshotState() {
    return JSON.stringify({
      projectId: state.projectId,
      projectName: state.projectName,
      activeTemplate: state.activeTemplate,
      renderMode: state.renderMode,
      fullScript: state.fullScript,
      scenes: state.scenes.map(s => ({ id: s.id, text: s.text, duration: s.duration, imagePrompt: s.imagePrompt || '' })),
      infographicOverrides: state.infographicOverrides,
      imageStyleId: state.imageStyleId,
      consistencyAnchor: state.consistencyAnchor,
      voiceId: state.voiceId,
      voiceRate: state.voiceRate,
      voicePitch: state.voicePitch,
      bgmId: state.bgmId,
      ratio: state.ratio,
      quality: state.quality,
      fps: state.fps,
      themeId: state.themeId,
      transition: state.transition,
      subtitleStyle: state.subtitleStyle,
      subtitlePosition: state.subtitlePosition,
      fontSizePct: state.fontSizePct,
      headline: state.headline,
      subheadline: state.subheadline,
      watermarkText: state.watermarkText
    });
  }

  function pushHistory() {
    if (isApplyingHistory) return;
    const snap = snapshotState();
    if (historyUndo.length && historyUndo[historyUndo.length - 1] === snap) return;
    historyUndo.push(snap);
    if (historyUndo.length > 30) historyUndo.shift();
    historyRedo.length = 0;
    updateUndoRedoButtons();
  }

  function restoreSnapshot(snapJson) {
    isApplyingHistory = true;
    try {
      const parsed = JSON.parse(snapJson);
      const oldMedias = new Map(state.scenes.map(s => [s.id, s.media]));
      state = {
        ...state,
        ...parsed,
        scenes: parsed.scenes.map(s => ({ ...s, media: oldMedias.get(s.id) || null })),
        infographicDeck: TPL.buildInfographicDeck(parsed.scenes, parsed.infographicOverrides || [])
      };
      syncFormFromState();
      scheduleSaveProject();
    } finally {
      isApplyingHistory = false;
      updateUndoRedoButtons();
    }
  }

  function performUndo() {
    if (historyUndo.length <= 1) return;
    const current = historyUndo.pop();
    historyRedo.push(current);
    restoreSnapshot(historyUndo[historyUndo.length - 1]);
    showToast('已撤销上一步操作');
  }

  function performRedo() {
    if (!historyRedo.length) return;
    const next = historyRedo.pop();
    historyUndo.push(next);
    restoreSnapshot(next);
    showToast('已重做操作');
  }

  function updateUndoRedoButtons() {
    const u = $('btn-undo');
    const r = $('btn-redo');
    if (u) u.disabled = historyUndo.length <= 1;
    if (r) r.disabled = historyRedo.length === 0;
  }

  /* ========================================================================
     按账号持久化当前项目 & 项目管理弹窗
     ======================================================================== */
  let saveTimer = null;
  function scheduleSaveProject() {
    if (!auth.getUser() || isGuestMode) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const serializable = {
        id: state.projectId,
        name: state.projectName || (state.headline || '未命名项目').slice(0, 18),
        data: {
          ...state,
          apiConfig: undefined,
          infographicDeck: undefined,
          scenes: state.scenes.map(s => ({
            id: s.id,
            text: s.text,
            duration: s.duration,
            imagePrompt: s.imagePrompt || ''
          }))
        }
      };
      auth.saveProject(serializable);
    }, 350);
  }

  function loadAccountProject(projectRecord) {
    const user = auth.getUser();
    const def = createDefaultState(projectRecord && projectRecord.name, user && user.nickname);
    if (!projectRecord || !projectRecord.data) {
      state = def;
    } else {
      const saved = projectRecord.data;
      const scenes = (Array.isArray(saved.scenes) && saved.scenes.length)
        ? saved.scenes.map(s => ({ ...s, media: null }))
        : def.scenes;
      const overrides = Array.isArray(saved.infographicOverrides) ? saved.infographicOverrides : [];
      state = {
        ...def,
        ...saved,
        projectId: projectRecord.id,
        projectName: projectRecord.name || saved.projectName || def.projectName,
        scenes,
        infographicOverrides: overrides,
        infographicDeck: TPL.buildInfographicDeck(scenes, overrides),
        apiConfig: loadApiConfig()
      };
    }
    currentTime = 0;
    historyUndo.length = 0;
    historyRedo.length = 0;
    auth.setActiveProjectId(state.projectId);
    syncFormFromState();
    pushHistory();
  }

  function openProjectsModal() {
    renderProjectList();
    $('projects-modal').classList.remove('hidden');
  }

  function renderProjectList() {
    const wrap = $('project-list');
    wrap.innerHTML = '';
    const list = auth.listProjects();
    if (!list.length) {
      wrap.innerHTML = '<p class="hint-block text-center">暂无已保存项目，当前作品会自动保存。</p>';
      return;
    }
    list.forEach(p => {
      const item = document.createElement('div');
      item.className = 'project-item' + (p.id === state.projectId ? ' active' : '');
      const scCount = (p.data && Array.isArray(p.data.scenes)) ? p.data.scenes.length : 0;
      const ratio = (p.data && p.data.ratio) || '9:16';
      item.innerHTML = `
        <div>
          <div class="project-item-title">${escapeHtml(p.name || '未命名项目')}</div>
          <div class="project-item-meta">${ratio} · ${scCount} 镜 · 更新于 ${formatRelativeDate(p.updatedAt)}</div>
        </div>
        <div class="project-item-actions">
          <button class="mini-icon-btn" data-rename-proj="${p.id}" type="button" title="重命名项目">✎</button>
          <button class="mini-icon-btn danger" data-del-proj="${p.id}" type="button" title="删除项目">✕</button>
        </div>
      `;

      item.addEventListener('click', e => {
        if (e.target.closest('[data-del-proj]') || e.target.closest('[data-rename-proj]')) return;
        stopPlayback();
        loadAccountProject(p);
        $('projects-modal').classList.add('hidden');
        showToast(`已切换至项目「${p.name}」`, 'success');
      });

      item.querySelector('[data-rename-proj]').addEventListener('click', e => {
        e.stopPropagation();
        const nextName = window.prompt('请输入新的项目名称', p.name || '');
        if (nextName === null) return;
        const trimmed = nextName.trim();
        if (!trimmed) return;
        auth.saveProject({ ...p, name: trimmed, data: p.data ? { ...p.data, projectName: trimmed } : p.data });
        if (p.id === state.projectId) {
          state.projectName = trimmed;
          updateScriptMetrics();
        }
        renderProjectList();
        showToast(`已重命名为「${trimmed}」`, 'success');
      });

      item.querySelector('[data-del-proj]').addEventListener('click', e => {
        e.stopPropagation();
        const remaining = auth.deleteProject(p.id);
        if (p.id === state.projectId) {
          if (remaining.length) {
            loadAccountProject(remaining[0]);
          } else {
            const user = auth.getUser();
            state = createDefaultState('我的首个短片', user && user.nickname);
            syncFormFromState();
            scheduleSaveProject();
          }
        }
        renderProjectList();
        showToast('项目已删除');
      });

      wrap.appendChild(item);
    });
  }

  function createNewProject(nameInput) {
    stopPlayback();
    const user = auth.getUser();
    const name = String(nameInput || '').trim() || `新项目 ${auth.listProjects().length + 1}`;
    state = createDefaultState(name, user && user.nickname);
    currentTime = 0;
    historyUndo.length = 0;
    historyRedo.length = 0;
    auth.setActiveProjectId(state.projectId);
    syncFormFromState();
    pushHistory();
    scheduleSaveProject();
    $('projects-modal').classList.add('hidden');
    showToast(`已创建并切换到「${name}」`, 'success');
  }

  /* ========================================================================
     登录 / 注册门禁控制
     ======================================================================== */
  function showAuthError(elId, msg) {
    const el = $(elId);
    if (!msg) {
      el.classList.add('hidden');
      el.textContent = '';
    } else {
      el.textContent = msg;
      el.classList.remove('hidden');
    }
  }

  function switchAuthMode(mode) {
    const isReg = mode === 'register' && auth.isSignupAllowed();
    $('auth-login-view').classList.toggle('hidden', isReg);
    $('auth-register-view').classList.toggle('hidden', !isReg);
    showAuthError('login-error', '');
    showAuthError('register-error', '');
    if (isReg) {
      $('reg-account').focus();
    } else {
      $('login-account').focus();
    }
  }

  function enterStudioForUser(user) {
    isGuestMode = false;
    $('auth-screen').classList.add('hidden');
    $('studio-shell').classList.remove('hidden');
    $('studio-shell').classList.remove('is-guest');
    $('guest-banner').classList.add('hidden');
    $('guest-gate-modal').classList.add('hidden');
    $('btn-guest-top-login').classList.add('hidden');
    $('user-chip').classList.remove('hidden');
    updateCloudStatusUI();

    const nick = user.nickname || '创作者';
    $('user-avatar-char').textContent = nick.slice(0, 1).toUpperCase();
    $('user-chip-name').textContent = nick;
    $('user-menu-nick').textContent = nick;
    $('user-menu-acc').textContent = user.account;

    if (!studioInitialized) {
      studioInitialized = true;
      bindStudioEvents();
    }

    const savedList = auth.listProjects();
    if (savedList.length > 0) {
      const lastId = auth.getActiveProjectId();
      const target = (lastId && savedList.find(p => p.id === lastId)) || savedList[0];
      loadAccountProject(target);
    } else {
      state = createDefaultState('我的首个短片', nick);
      historyUndo.length = 0;
      historyRedo.length = 0;
      auth.setActiveProjectId(state.projectId);
      syncFormFromState();
      pushHistory();
      scheduleSaveProject();
    }

    requestAnimationFrame(() => updateCanvasResolutionAndLayout());
  }

  function updateCloudStatusUI() {
    const isCloud = auth.isCloud;
    const pill = $('cloud-sync-pill');
    const txt = $('cloud-sync-text');
    if (pill && txt) {
      pill.classList.toggle('online', isCloud);
      txt.textContent = isCloud ? '云端互联' : '本机保存';
    }
  }

  function updateFirstVisitHint() {
    const canSignUp = auth.isSignupAllowed();
    const switchBar = $('auth-switch-bar');
    const closedBar = $('auth-signup-closed');
    if (switchBar) switchBar.classList.toggle('hidden', !canSignUp);
    if (closedBar) closedBar.classList.toggle('hidden', canSignUp);

    const tip = $('auth-first-tip');
    if (tip) {
      tip.classList.toggle('hidden', !canSignUp || auth.isCloud || auth.getUserCount() > 0);
    }
    updateCloudStatusUI();
  }

  function handleLogout(silentMsg) {
    stopPlayback();
    audioEngine.stopPreviewBGM();
    auth.logout();
    $('user-dropdown').classList.add('hidden');
    $('studio-shell').classList.add('hidden');
    $('auth-screen').classList.remove('hidden');
    $('login-password').value = '';
    updateFirstVisitHint();
    switchAuthMode('login');
    showToast(typeof silentMsg === 'string' ? silentMsg : '已安全退出登录');
  }

  window.addEventListener('xuzhen:session-expired', () => {
    if (!$('studio-shell').classList.contains('hidden')) {
      handleLogout('登录状态已过期，请重新登录');
    }
  });

  function enterStudioAsGuest() {
    stopPlayback();
    audioEngine.stopPreviewBGM();
    isGuestMode = true;
    $('auth-screen').classList.add('hidden');
    $('studio-shell').classList.remove('hidden');
    $('studio-shell').classList.add('is-guest');
    $('guest-banner').classList.remove('hidden');
    $('guest-gate-modal').classList.add('hidden');
    $('btn-guest-top-login').classList.remove('hidden');
    $('user-chip').classList.add('hidden');

    const syncTxt = $('cloud-sync-text');
    if (syncTxt) syncTxt.textContent = '游客预览';

    if (!studioInitialized) {
      studioInitialized = true;
      bindStudioEvents();
    }

    state = createDefaultState('示例项目（仅预览）', '絮帧');
    currentTime = 0;
    historyUndo.length = 0;
    historyRedo.length = 0;
    syncFormFromState();
    requestAnimationFrame(() => updateCanvasResolutionAndLayout());
    if (ns.Telemetry) ns.Telemetry.track('guest_browse', { path: '/' });
  }

  function returnToLoginFromGuest() {
    stopPlayback();
    audioEngine.stopPreviewBGM();
    isGuestMode = false;
    $('guest-gate-modal').classList.add('hidden');
    $('guest-banner').classList.add('hidden');
    $('studio-shell').classList.add('hidden');
    $('studio-shell').classList.remove('is-guest');
    $('btn-guest-top-login').classList.add('hidden');
    $('user-chip').classList.remove('hidden');
    $('auth-screen').classList.remove('hidden');
    updateFirstVisitHint();
    switchAuthMode('login');
  }

  function describeBlockedTarget(el) {
    if (!el) return '';
    if (el.id === 'btn-open-export') return '导出成片';
    if (el.id === 'btn-play-pause' || el.id === 'canvas-center-play' || el.id === 'preview-canvas') return '预览播放';
    if (el.id === 'btn-api-settings') return '接口配置';
    if (el.id === 'btn-open-projects') return '项目管理';
    if (el.id === 'btn-reset') return '重置模板';
    if (el.id === 'btn-save-cover') return '保存封面';
    if (el.id === 'btn-download-srt') return '导出字幕';
    if (el.id === 'btn-toggle-safe') return '安全区切换';
    const raw = (el.getAttribute && el.getAttribute('title')) || el.textContent || el.getAttribute?.('placeholder') || '';
    const cleaned = String(raw).replace(/\s+/g, ' ').trim().slice(0, 18);
    return cleaned || '编辑与创作';
  }

  function promptGuestLogin(actionLabel) {
    const now = Date.now();
    if (now - lastGuestPromptAt < 350 && !$('guest-gate-modal').classList.contains('hidden')) return;
    lastGuestPromptAt = now;
    const actEl = $('guest-gate-action');
    if (actEl) {
      if (actionLabel) {
        actEl.textContent = `已拦截操作：${actionLabel}`;
        actEl.classList.remove('hidden');
      } else {
        actEl.classList.add('hidden');
      }
    }
    $('guest-gate-modal').classList.remove('hidden');
  }

  function bindGuestGuard() {
    const shell = $('studio-shell');
    const ALLOW_SELECTOR = '.editor-tab, #btn-guest-top-login, #btn-guest-banner-login, #btn-open-dashboard';
    const BLOCK_SELECTOR = 'button, a, input, textarea, select, label, .tl-block, .scene-card, .mode-card, .style-chip, .voice-card, .bgm-card, .ratio-card, .theme-card, .tpl-pill, .seg-btn, .canvas-frame';

    const intercept = e => {
      if (!isGuestMode) return;
      const target = e.target;
      if (!target || typeof target.closest !== 'function') return;
      if (target.closest(ALLOW_SELECTOR)) return;

      const blockedEl = target.closest(BLOCK_SELECTOR);
      if (!blockedEl) return;

      e.preventDefault();
      e.stopImmediatePropagation();
      e.stopPropagation();

      if (typeof target.blur === 'function' && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) {
        target.blur();
      }
      promptGuestLogin(describeBlockedTarget(blockedEl));
    };

    ['click', 'mousedown', 'focusin', 'change', 'input', 'submit'].forEach(evt => {
      shell.addEventListener(evt, intercept, true);
    });

    $('btn-guest-top-login').addEventListener('click', returnToLoginFromGuest);
    $('btn-guest-banner-login').addEventListener('click', returnToLoginFromGuest);
    $('btn-guest-modal-login').addEventListener('click', returnToLoginFromGuest);

    const closeGuestModal = () => $('guest-gate-modal').classList.add('hidden');
    $('btn-guest-modal-close').addEventListener('click', closeGuestModal);
    $('btn-guest-modal-cancel').addEventListener('click', closeGuestModal);
    $('guest-gate-modal').addEventListener('click', e => {
      if (e.target === $('guest-gate-modal')) closeGuestModal();
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !$('guest-gate-modal').classList.contains('hidden')) {
        closeGuestModal();
      }
    });
  }

  function bindAuthEvents() {
    $('btn-goto-register').addEventListener('click', () => switchAuthMode('register'));
    $('btn-goto-login').addEventListener('click', () => switchAuthMode('login'));
    $('btn-guest-browse').addEventListener('click', enterStudioAsGuest);
    bindGuestGuard();

    document.querySelectorAll('[data-toggle-pwd]').forEach(btn => {
      btn.addEventListener('click', () => {
        const inp = $(btn.dataset.togglePwd);
        if (!inp) return;
        inp.type = inp.type === 'password' ? 'text' : 'password';
      });
    });

    $('form-login').addEventListener('submit', async e => {
      e.preventDefault();
      showAuthError('login-error', '');
      const submitBtn = $('btn-login-submit');
      const oldText = submitBtn ? submitBtn.textContent : '登录';
      if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = '登录中...'; }
      try {
        const user = await auth.login({
          account: $('login-account').value,
          password: $('login-password').value,
          remember: $('login-remember').checked
        });
        enterStudioForUser(user);
        if (ns.Telemetry) ns.Telemetry.track('login', { account: user.account });
        showToast(`欢迎回来，${user.nickname}`, 'success');
      } catch (err) {
        showAuthError('login-error', err.message || '登录失败');
      } finally {
        if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = oldText; }
      }
    });

    $('form-register').addEventListener('submit', async e => {
      e.preventDefault();
      showAuthError('register-error', '');
      const submitBtn = $('btn-register-submit');
      const oldText = submitBtn ? submitBtn.textContent : '注册并进入工作台';
      if (submitBtn) { submitBtn.disabled = true; submitBtn.textContent = '注册中...'; }
      try {
        const user = await auth.register({
          account: $('reg-account').value,
          nickname: $('reg-nickname').value,
          password: $('reg-password').value,
          confirmPassword: $('reg-confirm').value
        });
        enterStudioForUser(user);
        if (ns.Telemetry) ns.Telemetry.track('register', { account: user.account });
        showToast(`注册成功，欢迎加入絮帧，${user.nickname}！`, 'success');
      } catch (err) {
        showAuthError('register-error', err.message || '注册失败');
      } finally {
        if (submitBtn) { submitBtn.disabled = false; submitBtn.textContent = oldText; }
      }
    });
  }

  /* ========================================================================
     画布尺寸自适应与静态帧刷新
     ======================================================================== */
  function rebuildInfographicDeck(resetOverrides = false) {
    if (resetOverrides) state.infographicOverrides = [];
    state.infographicDeck = TPL.buildInfographicDeck(state.scenes, state.infographicOverrides);
    renderDeckSlideList();
  }

  function updateCanvasResolutionAndLayout() {
    const ratioObj = TPL.ASPECT_RATIOS.find(r => r.id === state.ratio) || TPL.ASPECT_RATIOS[0];
    const [pW, pH] = ratioObj.dims[720];
    const [eW, eH] = ratioObj.dims[state.quality] || ratioObj.dims[720];

    if (previewCanvas.width !== pW || previewCanvas.height !== pH) {
      previewCanvas.width = pW;
      previewCanvas.height = pH;
    }

    const availW = Math.max(180, stageViewport.clientWidth - 40);
    const availH = Math.max(180, stageViewport.clientHeight - 32);
    const aspect = pW / pH;

    let frameW = availW;
    let frameH = frameW / aspect;
    if (frameH > availH) {
      frameH = availH;
      frameW = frameH * aspect;
    }
    canvasFrame.style.width = Math.floor(frameW) + 'px';
    canvasFrame.style.height = Math.floor(frameH) + 'px';

    $('stage-ratio-tag').textContent = `${ratioObj.label} ${ratioObj.sub}`;
    $('stage-res-tag').textContent = `${eW}×${eH} · ${state.fps}fps`;
    $('ratio-res-badge').textContent = `${eW} × ${eH}`;

    drawCurrentFrame();
  }

  function drawCurrentFrame() {
    const total = getTotalDuration();
    if (currentTime > total) currentTime = Math.max(0, total - 0.01);

    renderer.renderFrame(previewCanvas, state, currentTime, {
      showSafeGuide: state.showSafeGuide,
      staticPreview: !isPlaying
    });

    const loc = renderer.locateScene(state.scenes, currentTime);
    $('time-current').textContent = formatTime(currentTime);
    $('time-total').textContent = formatTime(total);
    $('stage-dur-tag').textContent = `${total.toFixed(1)}s`;
    $('active-scene-indicator').textContent = `镜 ${loc.index + 1} / ${Math.max(1, state.scenes.length)}`;

    const pct = total > 0 ? (currentTime / total) * 100 : 0;
    $('timeline-scrubber').value = Math.round(pct * 10);
    $('timeline-playhead').style.left = pct.toFixed(2) + '%';

    if (state.activeSceneIdx !== loc.index) {
      state.activeSceneIdx = loc.index;
      highlightActiveSceneUI(loc.index);
    }
  }

  function highlightActiveSceneUI(idx) {
    document.querySelectorAll('.tl-block').forEach((el, i) => el.classList.toggle('active', i === idx));
    document.querySelectorAll('.scene-card').forEach((el, i) => el.classList.toggle('active', i === idx));
  }

  /* ========================================================================
     实时播放控制（含防切镜吞字智能同步）
     ======================================================================== */
  function startPlayback() {
    if (!state.scenes.length) {
      showToast('请先输入文案或添加分镜', 'error');
      return;
    }
    const total = getTotalDuration();
    if (currentTime >= total - 0.05) currentTime = 0;

    audioEngine.stopPreviewBGM();
    $('btn-preview-bgm').textContent = '试听配乐';

    isPlaying = true;
    lastPreviewSpokenIdx = -1;

    $('ico-play').classList.add('hidden');
    $('ico-pause').classList.remove('hidden');
    canvasFrame.classList.add('playing');

    const ctx = audioEngine.getAudioContext();
    const remain = Math.max(0.2, total - currentTime);
    if (state.bgmId !== 'none') {
      liveBgmHandle = audioEngine.scheduleBGM(
        ctx,
        ctx.destination,
        state.bgmId,
        ctx.currentTime + 0.03,
        remain + 4,
        state.bgmVolume / 100,
        state.bgmDucking,
        true
      );
    }

    if (state.ttsMode === 'custom' && audioEngine.customVoiceBuffer) {
      if (currentTime < audioEngine.customVoiceBuffer.duration) {
        const src = ctx.createBufferSource();
        const gain = ctx.createGain();
        src.buffer = audioEngine.customVoiceBuffer;
        gain.gain.value = (state.voiceVolume || 100) / 100;
        src.connect(gain);
        gain.connect(ctx.destination);
        src.start(ctx.currentTime + 0.03, currentTime);
        liveVoiceNode = src;
      }
    }

    state.scenes.forEach(sc => {
      if (sc.media && sc.media.type === 'video' && sc.media.el) {
        sc.media.el.muted = true;
        sc.media.el.loop = true;
        sc.media.el.play().catch(() => {});
      }
    });

    let lastTickWall = performance.now();

    const tick = () => {
      if (!isPlaying) return;
      const nowWall = performance.now();
      const dt = Math.min(0.1, Math.max(0, (nowWall - lastTickWall) / 1000));
      lastTickWall = nowWall;

      const tot = getTotalDuration();
      const curLoc = renderer.locateScene(state.scenes, currentTime);

      if (curLoc.index !== lastPreviewSpokenIdx) {
        lastPreviewSpokenIdx = curLoc.index;
        triggerScenePreviewVoice(state.scenes[curLoc.index], false);
      }

      let sceneEnd = 0;
      for (let i = 0; i <= curLoc.index; i++) {
        sceneEnd += Math.max(0.5, Number(state.scenes[i].duration) || 3);
      }

      let nextTime = currentTime + dt;

      if (
        state.ttsMode === 'browser' &&
        state.voiceVolume > 0 &&
        nextTime >= sceneEnd - 0.04 &&
        audioEngine.isBrowserSpeechHolding(240)
      ) {
        nextTime = Math.min(currentTime, sceneEnd - 0.04);
      }

      currentTime = nextTime;

      if (currentTime >= tot) {
        currentTime = tot;
        drawCurrentFrame();
        stopPlayback();
        return;
      }

      drawCurrentFrame();
      rafHandle = requestAnimationFrame(tick);
    };

    rafHandle = requestAnimationFrame(tick);
  }

  function triggerScenePreviewVoice(scene, forceCancel = true) {
    if (!scene || !scene.text || state.voiceVolume <= 0) return;
    const profile = TPL.VOICE_PROFILES.find(v => v.id === state.voiceId) || TPL.VOICE_PROFILES[0];

    if (state.ttsMode === 'browser') {
      audioEngine.speakBrowser(scene.text, profile, {
        rate: state.voiceRate,
        pitch: state.voicePitch,
        volume: state.voiceVolume / 100,
        sysVoiceOverride: state.sysVoiceOverride,
        forceCancel
      });
    } else if (state.ttsMode === 'local-neural') {
      audioEngine
        .synthesizeLocalNeuralTTS(scene.text, profile, state.voiceRate, null, state.voicePitch)
        .then(buf => {
          if (isPlaying && buf) {
            if (liveVoiceNode) { try { liveVoiceNode.stop(); } catch (e) { /* ignore */ } }
            liveVoiceNode = audioEngine.playBuffer(buf, state.voiceVolume / 100);
          }
        })
        .catch(() => {});
    } else if (state.ttsMode === 'cloud' && hasCloudTtsReady(state.apiConfig)) {
      audioEngine
        .synthesizeCloudTTS(scene.text, profile, state.voiceRate, state.apiConfig)
        .then(buf => {
          if (isPlaying && buf) {
            if (liveVoiceNode) { try { liveVoiceNode.stop(); } catch (e) { /* ignore */ } }
            liveVoiceNode = audioEngine.playBuffer(buf, state.voiceVolume / 100);
          }
        })
        .catch(() => {});
    }
  }

  function stopPlayback() {
    isPlaying = false;
    if (rafHandle) {
      cancelAnimationFrame(rafHandle);
      rafHandle = null;
    }
    if (liveBgmHandle) {
      liveBgmHandle.stop();
      liveBgmHandle = null;
    }
    if (liveVoiceNode) {
      try { liveVoiceNode.stop(); } catch (e) { /* ignore */ }
      liveVoiceNode = null;
    }
    audioEngine.stopBrowserSpeech();
    state.scenes.forEach(sc => {
      if (sc.media && sc.media.type === 'video' && sc.media.el) {
        try { sc.media.el.pause(); } catch (e) { /* ignore */ }
      }
    });
    $('ico-play').classList.remove('hidden');
    $('ico-pause').classList.add('hidden');
    canvasFrame.classList.remove('playing');
  }

  function jumpToScene(index) {
    const idx = Math.max(0, Math.min(state.scenes.length - 1, index));
    let t = 0;
    for (let i = 0; i < idx; i++) {
      t += Math.max(0.5, Number(state.scenes[i].duration) || 3);
    }
    const wasPlaying = isPlaying;
    if (wasPlaying) stopPlayback();
    currentTime = t + 0.01;
    state.activeSceneIdx = idx;
    highlightActiveSceneUI(idx);
    drawCurrentFrame();
    if (wasPlaying) startPlayback();
  }

  /* ========================================================================
     UI 渲染函数
     ======================================================================== */
  function updateRenderModeUI() {
    const mode = state.renderMode || 'infographic';
    document.querySelectorAll('#render-mode-grid .mode-card').forEach(c => {
      c.classList.toggle('active', c.dataset.renderMode === mode);
    });

    const labels = {
      infographic: { badge: '动态导图', tag: '动态导图' },
      'ai-image': { badge: 'AI 分镜配图', tag: 'AI 配图' },
      theme: { badge: '背景与素材', tag: '主题背景' }
    };
    const info = labels[mode] || labels.infographic;
    $('mode-active-badge').textContent = info.badge;
    $('stage-mode-tag').textContent = info.tag;

    $('infographic-deck-panel').classList.toggle('hidden', mode !== 'infographic');
    $('ai-image-panel').classList.toggle('hidden', mode !== 'ai-image');
  }

  function renderDeckSlideList() {
    const wrap = $('deck-slide-list');
    if (!wrap) return;
    wrap.innerHTML = '';
    const deck = state.infographicDeck || { slides: [] };

    deck.slides.forEach((sl, sIdx) => {
      const row = document.createElement('div');
      row.className = 'deck-slide-row';
      const optsHtml = TPL.INFOGRAPHIC_LAYOUTS.map(
        l => `<option value="${l.id}" ${sl.layout === l.id ? 'selected' : ''}>${l.name}</option>`
      ).join('');

      row.innerHTML = `
        <span class="deck-slide-badge" title="点击跳至该页预览">页 ${sIdx + 1}</span>
        <input class="deck-slide-heading" type="text" value="${escapeHtml(sl.heading)}" placeholder="本页小标题" />
        <select class="deck-slide-select">${optsHtml}</select>
      `;

      row.querySelector('.deck-slide-badge').addEventListener('click', () => {
        if (sl.sceneIndices && sl.sceneIndices.length) jumpToScene(sl.sceneIndices[0]);
      });

      const headingInput = row.querySelector('.deck-slide-heading');
      headingInput.addEventListener('input', () => {
        state.infographicOverrides[sIdx] = {
          ...(state.infographicOverrides[sIdx] || {}),
          customHeading: headingInput.value.trim()
        };
        sl.heading = headingInput.value.trim() || `核心要点 ${sIdx + 1}`;
        drawCurrentFrame();
        scheduleSaveProject();
      });

      const sel = row.querySelector('.deck-slide-select');
      sel.addEventListener('change', () => {
        state.infographicOverrides[sIdx] = {
          ...(state.infographicOverrides[sIdx] || {}),
          layout: sel.value
        };
        sl.layout = sel.value;
        if (sl.sceneIndices && sl.sceneIndices.length) jumpToScene(sl.sceneIndices[0]);
        drawCurrentFrame();
        pushHistory();
        scheduleSaveProject();
      });

      wrap.appendChild(row);
    });
  }

  function renderImageStyleGrid() {
    const grid = $('img-style-grid');
    if (!grid) return;
    grid.innerHTML = '';
    TPL.IMAGE_STYLES.forEach(st => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'style-chip' + (state.imageStyleId === st.id ? ' active' : '');
      btn.textContent = st.name;
      btn.addEventListener('click', () => {
        state.imageStyleId = st.id;
        renderImageStyleGrid();
        scheduleSaveProject();
      });
      grid.appendChild(btn);
    });
  }

  async function generateSingleSceneAIImage(idx, triggerBtn) {
    const sc = state.scenes[idx];
    if (!sc) return;
    const styleObj = TPL.IMAGE_STYLES.find(s => s.id === state.imageStyleId) || TPL.IMAGE_STYLES[0];
    const oldText = triggerBtn ? triggerBtn.textContent : '';
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = '生图中...';
    }
    try {
      const media = await aiImageEngine.generateSceneImage({
        sceneText: sc.text,
        customPrompt: sc.imagePrompt || '',
        styleObj,
        consistencyAnchor: state.consistencyAnchor,
        ratio: state.ratio,
        imageResolution: state.imageResolution || '0.5K',
        apiConfig: state.apiConfig
      });
      sc.media = media;
      if (state.renderMode === 'infographic') {
        state.renderMode = 'ai-image';
        updateRenderModeUI();
      }
      renderSceneList();
      jumpToScene(idx);
      const qNote = typeof media.quotaRemaining === 'number' ? `（今日剩余 ${media.quotaRemaining} 张）` : '';
      if (ns.Telemetry) ns.Telemetry.track('ai_image', { scene: idx + 1, ratio: state.ratio });
      showToast(`镜 ${idx + 1} 配图已生成${qNote}`, 'success');
    } catch (err) {
      showToast(`镜 ${idx + 1} 生图失败：${err.message}`, 'error');
    } finally {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = oldText;
      }
    }
  }

  async function generateAllSceneAIImages() {
    if (isBatchGeneratingImages) {
      batchGenCancelFlag = true;
      showToast('正在停止批量配图...');
      return;
    }
    if (!state.scenes.length) {
      showToast('请先输入文案并拆分分镜', 'error');
      return;
    }

    const provider = (state.apiConfig && state.apiConfig.imgProvider) ||
      (cloud && cloud.enabled ? 'cloud' : 'pollinations');
    const providerMeta = ns.IMAGE_PROVIDERS[provider];
    const hasKey = !!(state.apiConfig && (state.apiConfig.geminiKey || state.apiConfig.imgKey || state.apiConfig.ttsKey));
    if (provider === 'cloud' && !(cloud && cloud.enabled)) {
      showToast('云端托管尚未配置，请先在「接口配置」填入 Gemini Key 或切换其他生图引擎', 'error');
      openApiModal();
      return;
    }
    if (providerMeta && providerMeta.needsKey && !hasKey) {
      showToast(`当前生图引擎需要 API Key，请先在「接口配置」中填写`, 'error');
      openApiModal();
      return;
    }

    isBatchGeneratingImages = true;
    batchGenCancelFlag = false;
    $('btn-ai-gen-all-text').textContent = '停止批量配图';
    $('ai-gen-progress-bar').classList.remove('hidden');
    $('ai-gen-progress-fill').style.width = '4%';

    if (state.renderMode === 'infographic') {
      state.renderMode = 'ai-image';
      updateRenderModeUI();
    }

    const styleObj = TPL.IMAGE_STYLES.find(s => s.id === state.imageStyleId) || TPL.IMAGE_STYLES[0];
    const baseSeed = Math.floor(Math.random() * 800000);
    let okCount = 0;

    for (let i = 0; i < state.scenes.length; i++) {
      if (batchGenCancelFlag) break;
      const pct = Math.round((i / state.scenes.length) * 100);
      $('ai-gen-progress-text').textContent = `正在为第 ${i + 1} / ${state.scenes.length} 镜生成配图...`;
      $('ai-gen-progress-fill').style.width = Math.max(8, pct) + '%';

      try {
        const media = await aiImageEngine.generateSceneImage({
          sceneText: state.scenes[i].text,
          customPrompt: state.scenes[i].imagePrompt || '',
          styleObj,
          consistencyAnchor: state.consistencyAnchor,
          ratio: state.ratio,
          imageResolution: state.imageResolution || '0.5K',
          apiConfig: state.apiConfig,
          seed: baseSeed + i
        });
        state.scenes[i].media = media;
        okCount++;
        if (ns.Telemetry) ns.Telemetry.track('ai_image', { scene: i + 1, batch: true, ratio: state.ratio });
        renderSceneList();
        jumpToScene(i);
        if (provider === 'pollinations' && i < state.scenes.length - 1 && !batchGenCancelFlag) {
          $('ai-gen-progress-text').textContent = `已完成第 ${i + 1} 镜，冷却 3 秒防限流后继续...`;
          await new Promise(r => setTimeout(r, 3500));
        }
      } catch (err) {
        showToast(`第 ${i + 1} 镜生图失败：${err.message}`, 'error');
        break;
      }
    }

    $('ai-gen-progress-fill').style.width = '100%';
    isBatchGeneratingImages = false;
    $('btn-ai-gen-all-text').textContent = '一键生成全部分镜配图';
    setTimeout(() => $('ai-gen-progress-bar').classList.add('hidden'), 1200);

    if (okCount > 0) {
      jumpToScene(0);
      showToast(`配图完成：已生成 ${okCount} / ${state.scenes.length} 镜`, 'success');
    }
  }

  function updateScriptMetrics() {
    const pure = (state.fullScript || '').replace(/[\s*]/g, '');
    const total = getTotalDuration();
    $('script-char-count').textContent = `${pure.length} 字`;
    $('script-est-duration').textContent = `预计 ${total.toFixed(1)} 秒`;
    $('scene-count-pill').textContent = `${state.scenes.length} 镜`;
    $('current-project-name').textContent = state.projectName || '未命名项目';
  }

  function renderTimelineBlocks() {
    const wrap = $('timeline-blocks');
    wrap.innerHTML = '';
    state.scenes.forEach((sc, idx) => {
      const dur = Math.max(0.5, Number(sc.duration) || 3);
      const block = document.createElement('div');
      block.className = 'tl-block' + (idx === state.activeSceneIdx ? ' active' : '');
      block.style.flex = `${dur} 1 0%`;
      block.title = `镜 ${idx + 1} (${dur}s): ${sc.text.replace(/\*/g, '')}`;
      block.innerHTML = `
        <div class="tl-block-num">镜${idx + 1} · ${dur}s</div>
        <div class="tl-block-text">${escapeHtml(sc.text.replace(/\*/g, ''))}</div>
      `;
      block.addEventListener('click', () => jumpToScene(idx));
      wrap.appendChild(block);
    });
    updateScriptMetrics();
    drawCurrentFrame();
  }

  function renderSceneList() {
    const list = $('scene-list');
    list.innerHTML = '';

    state.scenes.forEach((sc, idx) => {
      const card = document.createElement('div');
      card.className = 'scene-card' + (idx === state.activeSceneIdx ? ' active' : '');

      const mediaHtml = sc.media
        ? `<img class="scene-thumb" src="${sc.media.thumbUrl || sc.media.url}" alt="" />
           <span class="scene-media-name">${escapeHtml(sc.media.name)}</span>
           <button class="mini-icon-btn danger" data-action="clear-media" type="button" title="移除本镜素材">✕</button>`
        : `<span>${state.renderMode === 'infographic' ? '动态导图自动排版' : '跟随主题底板'}</span>`;

      card.innerHTML = `
        <div class="scene-card-head">
          <button class="scene-idx-btn" data-action="jump" type="button">镜 ${String(idx + 1).padStart(2, '0')}</button>
          <div class="scene-card-tools">
            <label class="scene-dur-wrap" title="分镜持续时长(秒)">
              <input class="scene-dur-input" type="number" min="1" max="28" step="0.5" value="${sc.duration}" />
              <span>s</span>
            </label>
            <button class="mini-icon-btn" data-action="up" type="button" title="上移" ${idx === 0 ? 'disabled' : ''}>↑</button>
            <button class="mini-icon-btn" data-action="down" type="button" title="下移" ${idx === state.scenes.length - 1 ? 'disabled' : ''}>↓</button>
            <button class="mini-icon-btn danger" data-action="del" type="button" title="删除">✕</button>
          </div>
        </div>
        <textarea class="scene-text-input" rows="2">${escapeHtml(sc.text)}</textarea>
        <div class="scene-prompt-row ${state.renderMode === 'ai-image' || sc.imagePrompt ? '' : 'hidden'}">
          <input class="scene-prompt-input" type="text" value="${escapeHtml(sc.imagePrompt || '')}" placeholder="可选画面描述（留空则自动按本镜文案译为英文生图）" />
        </div>
        <div class="scene-media-bar">
          <div class="scene-media-tag">${mediaHtml}</div>
          <div class="scene-media-btns">
            <button class="btn btn-secondary btn-xs" data-action="ai-img" type="button">AI 配图</button>
            <label class="btn btn-ghost btn-xs upload-btn-label">
              <span>${sc.media ? '换图' : '本地图'}</span>
              <input type="file" accept="image/*,video/*" hidden />
            </label>
          </div>
        </div>
      `;

      card.querySelector('[data-action="jump"]').addEventListener('click', () => jumpToScene(idx));

      const txtEl = card.querySelector('.scene-text-input');
      txtEl.addEventListener('input', () => {
        sc.text = txtEl.value;
        state.fullScript = state.scenes.map(s => s.text).join('\n');
        $('input-full-script').value = state.fullScript;
        rebuildInfographicDeck();
        renderTimelineBlocks();
        scheduleSaveProject();
      });
      txtEl.addEventListener('change', () => pushHistory());
      txtEl.addEventListener('focus', () => {
        if (!isPlaying) jumpToScene(idx);
      });

      const promptInput = card.querySelector('.scene-prompt-input');
      if (promptInput) {
        promptInput.addEventListener('input', () => {
          sc.imagePrompt = promptInput.value;
          scheduleSaveProject();
        });
      }

      const durEl = card.querySelector('.scene-dur-input');
      durEl.addEventListener('change', () => {
        const v = Math.max(1, Math.min(28, parseFloat(durEl.value) || 3));
        sc.duration = Math.round(v * 10) / 10;
        durEl.value = sc.duration;
        rebuildInfographicDeck();
        renderTimelineBlocks();
        pushHistory();
        scheduleSaveProject();
      });

      card.querySelector('[data-action="up"]').addEventListener('click', () => {
        if (idx <= 0) return;
        [state.scenes[idx - 1], state.scenes[idx]] = [state.scenes[idx], state.scenes[idx - 1]];
        syncScriptFromScenes();
        rebuildInfographicDeck();
        renderSceneList();
        pushHistory();
        scheduleSaveProject();
      });
      card.querySelector('[data-action="down"]').addEventListener('click', () => {
        if (idx >= state.scenes.length - 1) return;
        [state.scenes[idx + 1], state.scenes[idx]] = [state.scenes[idx], state.scenes[idx + 1]];
        syncScriptFromScenes();
        rebuildInfographicDeck();
        renderSceneList();
        pushHistory();
        scheduleSaveProject();
      });
      card.querySelector('[data-action="del"]').addEventListener('click', () => {
        if (state.scenes.length <= 1) {
          showToast('至少需要保留 1 个分镜', 'error');
          return;
        }
        state.scenes.splice(idx, 1);
        syncScriptFromScenes();
        rebuildInfographicDeck(true);
        renderSceneList();
        pushHistory();
        scheduleSaveProject();
      });

      const aiBtn = card.querySelector('[data-action="ai-img"]');
      aiBtn.addEventListener('click', () => generateSingleSceneAIImage(idx, aiBtn));

      const clearMediaBtn = card.querySelector('[data-action="clear-media"]');
      if (clearMediaBtn) {
        clearMediaBtn.addEventListener('click', () => {
          sc.media = null;
          renderSceneList();
          drawCurrentFrame();
          updateClearMediaButton();
        });
      }

      const fileInput = card.querySelector('input[type="file"]');
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;
        try {
          sc.media = await loadMediaFile(file);
          if (state.renderMode === 'infographic') {
            state.renderMode = 'theme';
            updateRenderModeUI();
          }
          renderSceneList();
          updateClearMediaButton();
          jumpToScene(idx);
          showToast(`已为镜 ${idx + 1} 替换素材`, 'success');
        } catch (err) {
          showToast('素材加载失败: ' + err.message, 'error');
        }
      });

      list.appendChild(card);
    });

    renderTimelineBlocks();
    updateClearMediaButton();
  }

  function syncScriptFromScenes() {
    state.fullScript = state.scenes.map(s => s.text).join('\n');
    $('input-full-script').value = state.fullScript;
  }

  function updateClearMediaButton() {
    const anyMedia = state.scenes.some(s => !!s.media);
    $('btn-clear-media').classList.toggle('hidden', !anyMedia);
  }

  function loadMediaFile(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      if (file.type.startsWith('video/')) {
        const video = document.createElement('video');
        video.muted = true;
        video.loop = true;
        video.playsInline = true;
        video.crossOrigin = 'anonymous';
        video.src = url;
        video.onloadeddata = () => {
          const tc = document.createElement('canvas');
          tc.width = 96;
          tc.height = 96;
          try { tc.getContext('2d').drawImage(video, 0, 0, 96, 96); } catch (e) { /* ignore */ }
          resolve({ type: 'video', url, thumbUrl: tc.toDataURL('image/jpeg', 0.7), name: file.name, el: video });
        };
        video.onerror = () => reject(new Error('无法解码视频文件'));
      } else {
        const img = new Image();
        img.onload = () => resolve({ type: 'image', url, thumbUrl: url, name: file.name, el: img });
        img.onerror = () => reject(new Error('无法读取图片文件'));
        img.src = url;
      }
    });
  }

  function renderVoiceGrid() {
    const grid = $('voice-grid');
    grid.innerHTML = '';
    TPL.VOICE_PROFILES.forEach(vp => {
      const card = document.createElement('div');
      card.className = 'voice-card' + (state.voiceId === vp.id ? ' active' : '');
      card.innerHTML = `
        <div class="voice-top">
          <div class="voice-avatar">
            <span class="voice-dot" style="background:${vp.color}">${vp.gender}</span>
            <span class="voice-name">${vp.name}</span>
          </div>
          <button class="voice-try-btn" type="button">试听</button>
        </div>
        <div class="voice-desc">${vp.tag} · ${vp.desc.split('·')[1] || vp.desc}</div>
      `;

      card.addEventListener('click', e => {
        if (e.target.closest('.voice-try-btn')) return;
        state.voiceId = vp.id;
        state.voiceRate = vp.defaultRate;
        state.voicePitch = vp.defaultPitch;
        $('range-rate').value = state.voiceRate;
        $('val-rate').textContent = state.voiceRate.toFixed(2) + 'x';
        $('range-pitch').value = state.voicePitch;
        $('val-pitch').textContent = state.voicePitch.toFixed(2);
        $('active-voice-label').textContent = `${vp.name} · ${vp.tag}`;
        renderVoiceGrid();
        pushHistory();
        scheduleSaveProject();
      });

      card.querySelector('.voice-try-btn').addEventListener('click', async e => {
        e.stopPropagation();
        if (state.ttsMode === 'local-neural') {
          try {
            showToast(audioEngine.isLocalNeuralReady() ? `正在试听本地真声「${vp.name}」...` : `首次试听正在加载 19MB 中文语音模型...`);
            const buf = await audioEngine.synthesizeLocalNeuralTTS(vp.sample, vp, state.voiceRate, null, state.voicePitch);
            audioEngine.playBuffer(buf, state.voiceVolume / 100);
          } catch (err) {
            showToast(err.message, 'error');
          }
        } else if (state.ttsMode === 'cloud') {
          try {
            showToast(`正在调用云端音色试听「${vp.name}」...`);
            const buf = await audioEngine.synthesizeCloudTTS(vp.sample, vp, state.voiceRate, state.apiConfig);
            audioEngine.playBuffer(buf, state.voiceVolume / 100);
            if (ns.Telemetry) ns.Telemetry.track('ai_tts', { voice: vp.name });
          } catch (err) {
            showToast(err.message, 'error');
          }
        } else {
          audioEngine.speakBrowser(vp.sample, vp, {
            rate: state.voiceRate,
            pitch: state.voicePitch,
            volume: state.voiceVolume / 100,
            sysVoiceOverride: state.sysVoiceOverride
          });
        }
      });

      grid.appendChild(card);
    });

    const cur = TPL.VOICE_PROFILES.find(v => v.id === state.voiceId) || TPL.VOICE_PROFILES[0];
    $('active-voice-label').textContent = `${cur.name} · ${cur.tag}`;
  }

  function populateSystemVoiceSelect(voices) {
    const sel = $('select-sys-voice');
    if (!sel) return;
    sel.innerHTML = '<option value="auto">智能匹配最佳中文声库（推荐）</option>';
    const sorted = [...voices].sort((a, b) => {
      const aZh = /^zh/i.test(a.lang) ? 0 : 1;
      const bZh = /^zh/i.test(b.lang) ? 0 : 1;
      return aZh - bZh || a.name.localeCompare(b.name);
    });
    sorted.forEach(v => {
      const opt = document.createElement('option');
      opt.value = v.name;
      opt.textContent = `${v.name} (${v.lang})`;
      sel.appendChild(opt);
    });
    sel.value = state.sysVoiceOverride || 'auto';
  }

  function renderBgmGrid() {
    const grid = $('bgm-grid');
    grid.innerHTML = '';
    const list = [...TPL.BGM_PRESETS];
    if (audioEngine.customBgmBuffer) {
      list.push({ id: 'custom-bgm', name: '本地配乐', sub: audioEngine.customBgmName.slice(0, 10) });
    }
    list.forEach(b => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'bgm-card' + (state.bgmId === b.id ? ' active' : '');
      card.innerHTML = `
        <span>${escapeHtml(b.name)}</span>
        <span class="bgm-card-sub">${escapeHtml(b.sub)}</span>
      `;
      card.addEventListener('click', () => {
        state.bgmId = b.id;
        audioEngine.stopPreviewBGM();
        $('btn-preview-bgm').textContent = '试听配乐';
        renderBgmGrid();
        pushHistory();
        scheduleSaveProject();
      });
      grid.appendChild(card);
    });
  }

  function renderRatioGrid() {
    const grid = $('ratio-grid');
    grid.innerHTML = '';
    TPL.ASPECT_RATIOS.forEach(r => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'ratio-card' + (state.ratio === r.id ? ' active' : '');
      card.innerHTML = `
        <div class="ratio-box-wrap">
          <div class="ratio-box" style="width:${r.boxW}px;height:${r.boxH}px"></div>
        </div>
        <span class="ratio-label">${r.label}</span>
        <span class="ratio-sub">${r.sub}</span>
      `;
      card.addEventListener('click', () => {
        state.ratio = r.id;
        renderRatioGrid();
        updateCanvasResolutionAndLayout();
        pushHistory();
        scheduleSaveProject();
        showToast(`画幅已切换为 ${r.label} (${r.sub})`, 'success');
      });
      grid.appendChild(card);
    });
  }

  function renderThemeGrid() {
    const grid = $('theme-grid');
    grid.innerHTML = '';
    TPL.VISUAL_THEMES.forEach(th => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'theme-card' + (state.themeId === th.id ? ' active' : '');
      card.innerHTML = `
        <div class="theme-swatch" style="background:${th.swatch}"></div>
        <div class="theme-meta">
          <div class="theme-name">${th.name}</div>
          <div class="theme-sub">${th.sub}</div>
        </div>
      `;
      card.addEventListener('click', () => {
        state.themeId = th.id;
        renderThemeGrid();
        drawCurrentFrame();
        pushHistory();
        scheduleSaveProject();
      });
      grid.appendChild(card);
    });
  }

  function renderSubtitleStyleGrid() {
    const grid = $('subtitle-style-grid');
    grid.innerHTML = '';
    TPL.SUBTITLE_STYLES.forEach(st => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'style-chip' + (state.subtitleStyle === st.id ? ' active' : '');
      btn.textContent = st.name;
      btn.addEventListener('click', () => {
        state.subtitleStyle = st.id;
        renderSubtitleStyleGrid();
        drawCurrentFrame();
        pushHistory();
        scheduleSaveProject();
      });
      grid.appendChild(btn);
    });
  }

  function syncFormFromState() {
    $('input-full-script').value = state.fullScript;
    $('input-consistency-anchor').value = state.consistencyAnchor || '';
    $('current-project-name').textContent = state.projectName || '未命名项目';

    document.querySelectorAll('#tts-mode-segment .seg-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.ttsMode === state.ttsMode);
    });
    updateTtsModeVisibility();

    $('range-rate').value = state.voiceRate;
    $('val-rate').textContent = Number(state.voiceRate).toFixed(2) + 'x';
    $('range-pitch').value = state.voicePitch;
    $('val-pitch').textContent = Number(state.voicePitch).toFixed(2);
    $('range-voice-vol').value = state.voiceVolume;
    $('val-voice-vol').textContent = state.voiceVolume + '%';
    $('range-bgm-vol').value = state.bgmVolume;
    $('val-bgm-vol').textContent = state.bgmVolume + '%';
    $('toggle-ducking').checked = !!state.bgmDucking;

    document.querySelectorAll('#quality-segment .seg-btn').forEach(b => {
      b.classList.toggle('active', Number(b.dataset.quality) === Number(state.quality));
    });
    document.querySelectorAll('#fps-segment .seg-btn').forEach(b => {
      b.classList.toggle('active', Number(b.dataset.fps) === Number(state.fps));
    });
    $('range-scrim').value = state.scrimOpacity;
    $('val-scrim').textContent = state.scrimOpacity + '%';
    $('toggle-kenburns').checked = !!state.kenBurns;
    $('select-transition').value = state.transition;

    document.querySelectorAll('#sub-pos-segment .seg-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.subPos === state.subtitlePosition);
    });
    $('range-font-size').value = state.fontSizePct;
    $('val-font-size').textContent = state.fontSizePct + '%';

    $('toggle-headline').checked = !!state.showHeadline;
    $('headline-inputs').classList.toggle('hidden', !state.showHeadline);
    $('input-headline').value = state.headline || '';
    $('input-subheadline').value = state.subheadline || '';

    $('toggle-waveform').checked = !!state.showWaveform;
    $('toggle-watermark').checked = !!state.showWatermark;
    $('watermark-inputs').classList.toggle('hidden', !state.showWatermark);
    $('input-watermark').value = state.watermarkText || '';

    document.querySelectorAll('.tpl-pill').forEach(p => {
      p.classList.toggle('active', p.dataset.template === state.activeTemplate);
    });
    document.querySelectorAll('#img-res-segment .seg-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.imgRes === (state.imageResolution || '0.5K'));
    });

    updateCloudStatusUI();
    updateRenderModeUI();
    updateApiStatusBadge();
    renderImageStyleGrid();
    renderDeckSlideList();
    renderSceneList();
    renderVoiceGrid();
    renderBgmGrid();
    renderRatioGrid();
    renderThemeGrid();
    renderSubtitleStyleGrid();
    updateCanvasResolutionAndLayout();
  }

  function updateVoiceDiversityBanner() {
    const box = $('voice-diversity-tip');
    const txt = $('voice-diversity-text');
    const btn = $('btn-unlock-real-voice');
    if (!box || !txt) return;

    if (state.ttsMode === 'custom') {
      box.classList.add('hidden');
      return;
    }
    if (state.ttsMode === 'cloud') {
      if (hasCloudTtsReady(state.apiConfig)) {
        box.classList.add('hidden');
      } else {
        txt.textContent = '填入 Google Gemini 或硅基流动 Key 后，8 种音色将切换为完全不同的真人声优。';
        if (btn) btn.textContent = '去配置';
        box.classList.remove('hidden');
      }
      return;
    }
    if (state.ttsMode === 'local-neural') {
      txt.textContent = '离线模式共用单个 19MB 轻量化声底（通过声学塑形区分），追求真实多声优请切「AI 真人声」。';
      if (btn) btn.textContent = '开启真人声';
      box.classList.remove('hidden');
      return;
    }
    const info = audioEngine.getBrowserVoiceDiversityInfo();
    if (info.isLimited) {
      txt.textContent = `当前浏览器仅提供 ${info.totalZh} 个系统机械声，因此多个音色听起来相近；开启「AI 真人声」即可解锁 8 种自然真人声优。`;
      if (btn) btn.textContent = '开启真人声';
      box.classList.remove('hidden');
    } else {
      box.classList.add('hidden');
    }
  }

  function updateTtsModeVisibility() {
    const mode = state.ttsMode;
    $('voice-selector-card').classList.toggle('hidden', mode === 'custom');
    $('custom-voice-card').classList.toggle('hidden', mode !== 'custom');
    $('system-voice-override-box').classList.toggle('hidden', mode !== 'browser');

    const hintMap = {
      cloud: hasCloudTtsReady(state.apiConfig)
        ? '已就绪：8 种音色均由独立真人声优（Gemini 3.8 / CosyVoice2 / 云端托管）合成，带自然呼吸与语气，直接写入 MP4。'
        : '点击顶部「接口配置」填入 Gemini Key（或硅基流动 Key），立刻解锁 8 种独立真人感声优，彻底告别机械音。',
      browser: '免费即时试听（若用 Edge 浏览器可自动调用微软免费自然中文声库）；导出成片时默认写入中文配音。',
      'local-neural': '纯离线模式：完全在浏览器本地运行 19MB 中文模型，无需任何 API Key 或网络。',
      custom: '用麦克风现场配音或导入本地 MP3/WAV 旁白，自动与背景音乐混音写入导出的视频。'
    };
    $('tts-mode-hint').textContent = hintMap[mode] || '';
    updateVoiceDiversityBanner();
  }

  function updateApiStatusBadge() {
    const cfg = state.apiConfig || {};
    const hasAnyKey = !!(cfg.geminiKey || cfg.ttsKey || cfg.imgKey || cfg.llmKey || (cloud && cloud.enabled));
    const hasLlm = !!((cfg.llmKey || cfg.ttsKey || cfg.imgKey) && cfg.llmEndpoint);
    $('api-status-dot').classList.toggle('connected', hasAnyKey);
    $('llm-mode-badge').textContent = hasLlm ? '云端大模型' : '内置生成';

    const imgProv = cfg.imgProvider || (cloud && cloud.enabled ? 'cloud' : 'pollinations');
    const provNames = {
      cloud: (cloud && cloud.enabled) ? '云端托管已就绪' : '云端未绑定',
      antdigital: (cfg.imgKey || cfg.ttsKey) ? '蚂蚁数科已就绪' : '蚂蚁数科 (待填Key)',
      gemini: (cfg.geminiKey || cfg.imgKey) ? 'Nano Banana 2 · 省额度' : 'Gemini (待填Key)',
      siliconflow: (cfg.imgKey || cfg.ttsKey) ? '硅基流动已就绪' : '硅基流动 (待填Key)',
      zhipu: (cfg.imgKey || cfg.ttsKey) ? '智谱已就绪' : '智谱 (待填Key)',
      openai: (cfg.imgKey || cfg.ttsKey) ? 'OpenAI 已就绪' : 'OpenAI (待填Key)',
      pollinations: '免 Key 公益兜底'
    };
    $('img-provider-badge').textContent = provNames[imgProv] || '免 Key 公益兜底';
    updateVoiceDiversityBanner();
  }

  /* ========================================================================
     模板切换、辅助写稿、封面 PNG & SRT 导出
     ======================================================================== */
  function applyTemplate(tplKey) {
    const t = TPL.SCRIPT_TEMPLATES[tplKey];
    if (!t) return;
    stopPlayback();
    state.activeTemplate = tplKey;
    state.renderMode = t.renderMode || 'theme';
    state.fullScript = t.script;
    state.scenes = TPL.smartSplitScript(t.script, state.voiceRate);
    state.ratio = t.ratio;
    state.themeId = t.theme;
    state.voiceId = t.voiceId;
    state.bgmId = t.bgmId;
    state.subtitleStyle = t.subtitleStyle;
    state.transition = t.transition;
    state.headline = t.headline;
    state.subheadline = t.subheadline;
    state.projectName = t.headline.slice(0, 14);
    state.consistencyAnchor = t.consistencyAnchor || '';
    state.activeSceneIdx = 0;
    currentTime = 0;
    rebuildInfographicDeck(true);
    syncFormFromState();
    pushHistory();
    scheduleSaveProject();
    showToast('已应用模板', 'success');
  }

  async function handleGenerateScript() {
    const topic = $('input-topic').value.trim();
    if (!topic) {
      showToast('请先输入一个视频主题', 'error');
      $('input-topic').focus();
      return;
    }

    const btn = $('btn-gen-script');
    const api = state.apiConfig;
    const llmKey = (api && (api.llmKey || api.ttsKey || api.imgKey)) || '';

    if (!llmKey && cloud && cloud.enabled) {
      btn.disabled = true;
      btn.textContent = '云端写稿中...';
      try {
        const res = await cloud.invokeAI({ action: 'script', topic });
        if (res && res.script) {
          state.fullScript = String(res.script).trim();
          state.headline = (res.headline || topic).slice(0, 18);
          state.subheadline = (res.subheadline || '絮帧创作工作台').slice(0, 14);
          state.projectName = state.headline;
          state.scenes = TPL.smartSplitScript(state.fullScript, state.voiceRate);
          currentTime = 0;
          rebuildInfographicDeck(true);
          syncFormFromState();
          pushHistory();
          scheduleSaveProject();
          if (ns.Telemetry) ns.Telemetry.track('ai_script', { topic: topic.slice(0, 24) });
          showToast('云端 AI 文案已生成', 'success');
          return;
        }
      } catch (err) {
        showToast('云端写稿暂不可用，已切换内置模板生成', 'info');
      } finally {
        btn.disabled = false;
        btn.textContent = '生成文案';
      }
    }

    if (llmKey && api.llmEndpoint) {
      btn.disabled = true;
      btn.textContent = '生成中...';
      try {
        const res = await fetch(api.llmEndpoint, {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${llmKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            model: api.llmModel || 'Qwen/Qwen2.5-7B-Instruct',
            messages: [
              {
                role: 'system',
                content: '你是资深短视频脚本策划。请根据用户主题写一段 4~5 句节奏清晰、逻辑紧凑的口播文案，每句一行，字数控制在 16~26 字，每句可用星号 *重点词* 标出 1 个关键词。只返回文案本身，不要编号和多余说明。'
              },
              { role: 'user', content: `视频主题：${topic}` }
            ],
            temperature: 0.72
          })
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const content = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
        if (!content) throw new Error('返回为空');
        state.fullScript = content.trim();
        state.headline = topic.length <= 16 ? topic : topic.slice(0, 16);
        state.projectName = state.headline;
        state.scenes = TPL.smartSplitScript(state.fullScript, state.voiceRate);
        currentTime = 0;
        rebuildInfographicDeck(true);
        syncFormFromState();
        pushHistory();
        scheduleSaveProject();
        showToast('文案已生成', 'success');
        return;
      } catch (err) {
        showToast('云端接口不可用，已切换内置模板生成', 'info');
      } finally {
        btn.disabled = false;
        btn.textContent = '生成文案';
      }
    }

    const local = TPL.generateLocalScript(topic);
    if (local) {
      stopPlayback();
      state.fullScript = local.script;
      state.headline = local.headline;
      state.subheadline = local.subheadline;
      state.projectName = topic.slice(0, 14);
      if (state.renderMode !== 'infographic') state.themeId = local.theme;
      state.bgmId = local.bgmId;
      state.scenes = TPL.smartSplitScript(local.script, state.voiceRate);
      currentTime = 0;
      rebuildInfographicDeck(true);
      syncFormFromState();
      pushHistory();
      scheduleSaveProject();
      showToast(`已生成「${topic}」结构化文案`, 'success');
    }
  }

  function downloadCoverPNG() {
    try {
      const dataUrl = renderer.exportCoverPNG(state, currentTime);
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `絮帧封面_${state.ratio.replace(':', 'x')}_${Date.now()}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      showToast('已保存高清封面图 PNG', 'success');
    } catch (err) {
      showToast('封面导出失败：' + err.message, 'error');
    }
  }

  function downloadSRTFile() {
    const srt = renderer.generateSRT(state.scenes);
    const blob = new Blob(['\uFEFF' + srt], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `絮帧字幕_${Date.now()}.srt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('已导出标准 .SRT 字幕', 'success');
  }

  /* ========================================================================
     视频成片导出弹窗
     ======================================================================== */
  function openExportModal() {
    stopPlayback();
    const ratioObj = TPL.ASPECT_RATIOS.find(r => r.id === state.ratio) || TPL.ASPECT_RATIOS[0];
    const [W, H] = ratioObj.dims[state.quality] || ratioObj.dims[720];
    const total = getTotalDuration();
    const voiceObj = TPL.VOICE_PROFILES.find(v => v.id === state.voiceId) || TPL.VOICE_PROFILES[0];
    const bgmObj = TPL.BGM_PRESETS.find(b => b.id === state.bgmId);
    const bgmLabel = state.bgmId === 'custom-bgm' ? '本地配乐' : (bgmObj ? bgmObj.name : '无');
    const modeLabel = state.renderMode === 'infographic'
      ? '动态导图'
      : state.renderMode === 'ai-image'
        ? 'AI 分镜配图'
        : '背景与素材';

    const voiceModeLabel = state.ttsMode === 'local-neural'
      ? `本地真声 (${voiceObj.name})`
      : state.ttsMode === 'cloud'
        ? `云端接口 (${voiceObj.name})`
        : state.ttsMode === 'custom'
          ? (audioEngine.customVoiceBuffer ? '自定义人声' : '未上传人声')
          : `内置中文真声 (${voiceObj.name})`;

    $('export-summary-grid').innerHTML = `
      <div class="summary-item"><div class="summary-label">画面模式 · 分辨率</div><div class="summary-val">${modeLabel} · ${W}×${H}</div></div>
      <div class="summary-item"><div class="summary-label">预计时长 · 帧率</div><div class="summary-val">${total.toFixed(1)} 秒 · ${state.fps} FPS</div></div>
      <div class="summary-item"><div class="summary-label">人声配音方案</div><div class="summary-val">${escapeHtml(voiceModeLabel)}</div></div>
      <div class="summary-item"><div class="summary-label">背景音乐 · 分镜</div><div class="summary-val">${escapeHtml(bgmLabel)} · ${state.scenes.length} 镜</div></div>
    `;

    $('export-browser-tts-box').classList.toggle('hidden', state.ttsMode !== 'browser');
    $('export-stage-config').classList.remove('hidden');
    $('export-stage-progress').classList.add('hidden');
    $('export-stage-done').classList.add('hidden');
    $('export-modal').classList.remove('hidden');
  }

  function closeExportModal() {
    if (exportAbortCtrl) {
      exportAbortCtrl.abort();
      exportAbortCtrl = null;
    }
    $('export-modal').classList.add('hidden');
    $('export-result-video').pause();
  }

  async function runVideoExport() {
    if (state.ttsMode === 'cloud' && !hasCloudTtsReady(state.apiConfig)) {
      showToast('请先在顶部「接口配置」中填写 Gemini 或云端 TTS API Key', 'error');
      openApiModal();
      return;
    }

    let preUnlockedAudioCtx = null;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      preUnlockedAudioCtx = new AC();
      if (preUnlockedAudioCtx.state === 'suspended') {
        preUnlockedAudioCtx.resume().catch(() => {});
      }
      audioEngine.getAudioContext();
    } catch (e) { /* fallback */ }

    const radio = document.querySelector('input[name="browserExportAudio"]:checked');
    const browserAudioMode = radio ? radio.value : 'local-neural';

    $('export-stage-config').classList.add('hidden');
    $('export-stage-progress').classList.remove('hidden');
    $('export-stage-done').classList.add('hidden');
    $('export-percent-text').textContent = '0%';
    $('export-progress-fill').style.width = '0%';
    $('export-status-text').textContent = '正在准备渲染...';

    exportAbortCtrl = new AbortController();

    try {
      const result = await renderer.exportVideo(state, audioEngine, {
        browserAudioMode,
        preUnlockedAudioCtx,
        signal: exportAbortCtrl.signal,
        onProgress: (pct, msg) => {
          $('export-percent-text').textContent = pct + '%';
          $('export-progress-fill').style.width = pct + '%';
          $('export-status-text').textContent = msg;
        }
      });

      exportAbortCtrl = null;
      if (lastExportUrl) URL.revokeObjectURL(lastExportUrl);
      lastExportUrl = result.url;

      const vid = $('export-result-video');
      vid.src = result.url;
      vid.muted = false;
      vid.volume = 1.0;
      vid.load();

      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      const filename = `絮帧_${state.ratio.replace(':', 'x')}_${stamp}.${result.ext}`;
      const dlBtn = $('btn-download-video');
      dlBtn.href = result.url;
      dlBtn.download = filename;

      const voiceBadge = result.hasVoiceTrack
        ? `<span class="info-pill info-pill-gold">✓ 已写入人声配音 (${result.bakedVoiceCount}段)</span>`
        : `<span class="info-pill">纯配乐模式（未含人声）</span>`;

      $('export-result-meta').innerHTML = `
        ${voiceBadge}
        <span class="info-pill info-pill-accent">${result.ext.toUpperCase()}</span>
        <span class="info-pill">${result.width}×${result.height}</span>
        <span class="info-pill">${result.duration.toFixed(1)}s</span>
        <span class="info-pill">${formatBytes(result.sizeBytes)}</span>
      `;

      $('export-stage-progress').classList.add('hidden');
      $('export-stage-done').classList.remove('hidden');
      if (ns.Telemetry) ns.Telemetry.track('export', { ratio: state.ratio, ext: result.ext, duration: Math.round(result.duration) });
      showToast(result.hasVoiceTrack ? '带配音高清成片已生成！' : '高清成片已生成！', 'success');
    } catch (err) {
      exportAbortCtrl = null;
      if (preUnlockedAudioCtx && preUnlockedAudioCtx.state !== 'closed') {
        preUnlockedAudioCtx.close().catch(() => {});
      }
      if (err && err.message === 'ABORTED') {
        showToast('已取消导出', 'info');
      } else {
        showToast('视频导出失败：' + (err.message || err), 'error');
      }
      $('export-stage-progress').classList.add('hidden');
      $('export-stage-config').classList.remove('hidden');
    }
  }

  /* ========================================================================
     扩展接口配置弹窗
     ======================================================================== */
  const TTS_PROVIDER_DEFAULTS = {
    'cloud-proxy': { endpoint: '', model: 'qwen-audio-3.1-tts-next' },
    antdigital: { endpoint: 'https://maas-api.antdigital.com/v1/audio/speech', model: 'qwen-audio-3.1-tts-next' },
    gemini: { endpoint: '', model: 'gemini-3.8-flash-lite-tts' },
    siliconflow: { endpoint: 'https://api.siliconflow.cn/v1/audio/speech', model: 'FunAudioLLM/CosyVoice2-0.5B' },
    openai: { endpoint: 'https://api.openai.com/v1/audio/speech', model: 'tts-1' },
    azure: { endpoint: '', model: 'eastasia' },
    custom: { endpoint: '', model: 'tts-1' }
  };

  function openApiModal() {
    const cfg = state.apiConfig || loadApiConfig();
    $('api-gemini-key').value = cfg.geminiKey || '';
    $('api-gemini-tts-model').value = cfg.geminiTtsModel || 'gemini-3.8-flash-lite-tts';
    $('api-gemini-img-model').value = cfg.geminiImgModel || 'gemini-3.1-flash-image-preview';

    $('api-img-provider').value = cfg.imgProvider || (cloud && cloud.enabled ? 'cloud' : 'pollinations');
    $('api-img-model').value = cfg.imgModel || '';
    $('api-img-endpoint').value = cfg.imgEndpoint || '';
    $('api-img-key').value = cfg.imgKey || '';

    $('api-tts-provider').value = cfg.ttsProvider || (cloud && cloud.enabled ? 'cloud-proxy' : 'gemini');
    $('api-tts-model').value = cfg.ttsModel || '';
    $('api-tts-endpoint').value = cfg.ttsEndpoint || '';
    $('api-tts-key').value = cfg.ttsKey || '';
    $('api-tts-voice-override').value = cfg.ttsVoiceOverride || '';
    $('api-llm-endpoint').value = cfg.llmEndpoint || '';
    $('api-llm-model').value = cfg.llmModel || '';
    $('api-llm-key').value = cfg.llmKey || '';
    $('api-modal').classList.remove('hidden');
  }

  function collectApiModalConfig() {
    const geminiKey = $('api-gemini-key').value.trim();
    const geminiTtsModel = $('api-gemini-tts-model').value.trim() || 'gemini-3.8-flash-lite-tts';
    const geminiImgModel = $('api-gemini-img-model').value.trim() || 'gemini-3.1-flash-image-preview';
    let imgProvider = $('api-img-provider').value;
    let ttsProvider = $('api-tts-provider').value;
    let imgModel = $('api-img-model').value.trim();
    let ttsModel = $('api-tts-model').value.trim();

    if (geminiKey) {
      if ((imgProvider === 'pollinations' || (imgProvider === 'cloud' && !(cloud && cloud.enabled))) && !$('api-img-key').value.trim()) {
        imgProvider = 'gemini';
        imgModel = geminiImgModel;
      }
      if ((ttsProvider === 'cloud-proxy' && !(cloud && cloud.enabled)) || (ttsProvider === 'gemini' && !ttsModel)) {
        ttsProvider = 'gemini';
        ttsModel = geminiTtsModel;
      }
    }

    return {
      geminiKey,
      geminiTtsModel,
      geminiImgModel,
      imgProvider,
      imgModel,
      imgEndpoint: $('api-img-endpoint').value.trim(),
      imgKey: $('api-img-key').value.trim(),
      ttsProvider,
      ttsModel,
      ttsEndpoint: $('api-tts-endpoint').value.trim(),
      ttsKey: $('api-tts-key').value.trim(),
      ttsVoiceOverride: $('api-tts-voice-override').value.trim(),
      llmEndpoint: $('api-llm-endpoint').value.trim(),
      llmModel: $('api-llm-model').value.trim(),
      llmKey: $('api-llm-key').value.trim()
    };
  }

  /* ========================================================================
     工作室事件绑定
     ======================================================================== */
  function bindStudioEvents() {
    // 顶部与移动端模板切换
    document.querySelectorAll('.tpl-pill').forEach(btn => {
      btn.addEventListener('click', () => applyTemplate(btn.dataset.template));
    });

    // 用户账号菜单与项目管理
    $('btn-user-menu').addEventListener('click', e => {
      e.stopPropagation();
      const dd = $('user-dropdown');
      const willOpen = dd.classList.contains('hidden');
      dd.classList.toggle('hidden', !willOpen);
      $('btn-user-menu').setAttribute('aria-expanded', String(willOpen));
    });
    document.addEventListener('click', e => {
      if (!e.target.closest('#user-chip')) {
        $('user-dropdown').classList.add('hidden');
      }
    });

    $('btn-open-projects').addEventListener('click', openProjectsModal);
    $('btn-menu-projects').addEventListener('click', () => {
      $('user-dropdown').classList.add('hidden');
      openProjectsModal();
    });
    $('btn-menu-new-project').addEventListener('click', () => {
      $('user-dropdown').classList.add('hidden');
      createNewProject();
    });
    $('btn-menu-reset').addEventListener('click', () => {
      $('user-dropdown').classList.add('hidden');
      applyTemplate('infographic-demo');
    });
    $('btn-menu-logout').addEventListener('click', handleLogout);

    $('btn-close-projects').addEventListener('click', () => $('projects-modal').classList.add('hidden'));
    $('btn-create-project').addEventListener('click', () => {
      const name = $('input-new-project-name').value;
      $('input-new-project-name').value = '';
      createNewProject(name);
    });

    // 撤销 / 重做 / 封面导出
    $('btn-undo').addEventListener('click', performUndo);
    $('btn-redo').addEventListener('click', performRedo);
    $('btn-save-cover').addEventListener('click', downloadCoverPNG);
    $('btn-result-cover').addEventListener('click', downloadCoverPNG);

    // 3大画面呈现模式切换
    document.querySelectorAll('#render-mode-grid .mode-card').forEach(card => {
      card.addEventListener('click', () => {
        const nextMode = card.dataset.renderMode;
        state.renderMode = nextMode;
        if (nextMode === 'infographic') {
          rebuildInfographicDeck();
        } else if (nextMode === 'ai-image') {
          if (state.headline === '字落成帧 · 高效结构化讲解') {
            state.headline = '分镜配图 · 一键生成视频';
            $('input-headline').value = state.headline;
          }
        }
        updateRenderModeUI();
        renderSceneList();
        drawCurrentFrame();
        pushHistory();
        scheduleSaveProject();
      });
    });

    $('btn-rebuild-deck').addEventListener('click', () => {
      rebuildInfographicDeck(true);
      drawCurrentFrame();
      pushHistory();
      showToast('已重新排版动态导图', 'success');
    });

    $('input-consistency-anchor').addEventListener('input', e => {
      state.consistencyAnchor = e.target.value;
      scheduleSaveProject();
    });
    document.querySelectorAll('#img-res-segment .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.imageResolution = btn.dataset.imgRes || '0.5K';
        document.querySelectorAll('#img-res-segment .seg-btn').forEach(b => b.classList.toggle('active', b === btn));
        scheduleSaveProject();
      });
    });
    $('btn-ai-gen-all').addEventListener('click', generateAllSceneAIImages);
    $('btn-open-img-api').addEventListener('click', openApiModal);
    $('btn-unlock-real-voice').addEventListener('click', () => {
      if (hasCloudTtsReady(state.apiConfig)) {
        state.ttsMode = 'cloud';
        document.querySelectorAll('#tts-mode-segment .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.ttsMode === 'cloud'));
        updateTtsModeVisibility();
        scheduleSaveProject();
        showToast('已切换为 8 种独立真人配音', 'success');
      } else {
        openApiModal();
      }
    });

    // 左侧三步标签切换
    document.querySelectorAll('.editor-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        const target = tab.dataset.tab;
        document.querySelectorAll('.editor-tab').forEach(t => {
          const active = t.dataset.tab === target;
          t.classList.toggle('active', active);
          t.setAttribute('aria-selected', String(active));
        });
        document.querySelectorAll('.tab-pane').forEach(p => {
          p.classList.toggle('active', p.id === 'tab-' + target);
        });
      });
    });

    $('btn-gen-script').addEventListener('click', handleGenerateScript);
    $('input-topic').addEventListener('keydown', e => {
      if (e.key === 'Enter') handleGenerateScript();
    });

    $('input-full-script').addEventListener('input', e => {
      state.fullScript = e.target.value;
      updateScriptMetrics();
      scheduleSaveProject();
    });

    $('btn-smart-split').addEventListener('click', () => {
      const text = $('input-full-script').value.trim();
      if (!text) {
        showToast('请先输入视频文案', 'error');
        return;
      }
      stopPlayback();
      const oldMedias = state.scenes.map(s => s.media);
      const nextScenes = TPL.smartSplitScript(text, state.voiceRate);
      nextScenes.forEach((sc, i) => {
        if (oldMedias[i]) sc.media = oldMedias[i];
      });
      state.scenes = nextScenes;

      const firstSentence = text.replace(/\*/g, '').split(/[。！？!?\n]/)[0].trim();
      if (firstSentence.length >= 4) {
        let niceHead = firstSentence;
        if (firstSentence.length > 22) {
          const firstClause = firstSentence.split(/[，,、；;：:]/)[0].trim();
          niceHead = firstClause.length >= 6 && firstClause.length <= 20
            ? firstClause
            : firstSentence.slice(0, 20).replace(/[，,、；;：:\s]+$/, '') + '…';
        }
        state.headline = niceHead;
        if (/^(我的首个短片|新建讲解短片|新项目)/.test(state.projectName || '')) {
          state.projectName = niceHead.replace(/…$/, '').slice(0, 14);
        }
        $('input-headline').value = state.headline;
      }

      state.activeSceneIdx = 0;
      currentTime = 0;
      rebuildInfographicDeck(true);
      renderSceneList();
      pushHistory();
      scheduleSaveProject();
      showToast(`已拆分为 ${nextScenes.length} 个分镜`, 'success');
    });

    $('btn-add-scene').addEventListener('click', () => {
      state.scenes.push({
        id: 'sc_' + Date.now(),
        text: '输入新的*分镜台词*...',
        duration: 3.5,
        media: null
      });
      syncScriptFromScenes();
      rebuildInfographicDeck();
      renderSceneList();
      jumpToScene(state.scenes.length - 1);
      pushHistory();
      scheduleSaveProject();
    });

    // 配音模式
    document.querySelectorAll('#tts-mode-segment .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.ttsMode = btn.dataset.ttsMode;
        document.querySelectorAll('#tts-mode-segment .seg-btn').forEach(b => b.classList.toggle('active', b === btn));
        updateTtsModeVisibility();
        scheduleSaveProject();
        if (state.ttsMode === 'cloud' && !hasCloudTtsReady(state.apiConfig)) {
          showToast('请先在顶部「接口配置」填入 Gemini 或硅基流动 Key 解锁真人配音');
        }
      });
    });

    $('select-sys-voice').addEventListener('change', e => {
      state.sysVoiceOverride = e.target.value;
      scheduleSaveProject();
    });

    $('range-rate').addEventListener('input', e => {
      state.voiceRate = parseFloat(e.target.value);
      $('val-rate').textContent = state.voiceRate.toFixed(2) + 'x';
      state.scenes.forEach(sc => {
        sc.duration = TPL.estimateSceneDuration(sc.text, state.voiceRate);
      });
      rebuildInfographicDeck();
      renderSceneList();
      scheduleSaveProject();
    });
    $('range-pitch').addEventListener('input', e => {
      state.voicePitch = parseFloat(e.target.value);
      $('val-pitch').textContent = state.voicePitch.toFixed(2);
      scheduleSaveProject();
    });
    $('range-voice-vol').addEventListener('input', e => {
      state.voiceVolume = parseInt(e.target.value, 10);
      $('val-voice-vol').textContent = state.voiceVolume + '%';
      scheduleSaveProject();
    });

    $('input-voice-file').addEventListener('change', async e => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const res = await audioEngine.loadCustomVoiceFile(file);
        $('custom-voice-status').textContent = `已加载 · ${res.duration.toFixed(1)}s`;
        const player = $('custom-voice-player');
        player.src = res.url;
        player.classList.remove('hidden');
        $('btn-clear-voice').classList.remove('hidden');
        showToast('自定义配音加载成功', 'success');
      } catch (err) {
        showToast('音频解码失败：' + err.message, 'error');
      }
    });

    $('btn-record-mic').addEventListener('click', async () => {
      const btn = $('btn-record-mic');
      if (!isMicRecording) {
        try {
          await audioEngine.startMicRecording();
          isMicRecording = true;
          btn.classList.add('recording');
          $('rec-btn-text').textContent = '点击停止录音';
          $('custom-voice-status').textContent = '录音中...';
          showToast('麦克风录音已开始');
        } catch (err) {
          showToast('无法启动麦克风：' + err.message, 'error');
        }
      } else {
        try {
          const res = await audioEngine.stopMicRecording();
          isMicRecording = false;
          btn.classList.remove('recording');
          $('rec-btn-text').textContent = '重新录音';
          $('custom-voice-status').textContent = `已录制 · ${res.duration.toFixed(1)}s`;
          const player = $('custom-voice-player');
          player.src = res.url;
          player.classList.remove('hidden');
          $('btn-clear-voice').classList.remove('hidden');
          showToast(`录音完成 (${res.duration.toFixed(1)}秒)`, 'success');
        } catch (err) {
          isMicRecording = false;
          btn.classList.remove('recording');
          $('rec-btn-text').textContent = '麦克风现场录音';
          showToast('录音保存失败：' + err.message, 'error');
        }
      }
    });

    $('btn-clear-voice').addEventListener('click', () => {
      audioEngine.clearCustomVoice();
      $('custom-voice-status').textContent = '未加载';
      $('custom-voice-player').classList.add('hidden');
      $('btn-clear-voice').classList.add('hidden');
      $('input-voice-file').value = '';
    });

    $('btn-preview-bgm').addEventListener('click', () => {
      if (state.bgmId === 'none') {
        showToast('请先选择一种背景音乐风格');
        return;
      }
      stopPlayback();
      audioEngine.togglePreviewBGM(state.bgmId, state.bgmVolume / 100, playing => {
        $('btn-preview-bgm').textContent = playing ? '停止试听' : '试听配乐';
      });
    });

    $('input-bgm-file').addEventListener('change', async e => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const res = await audioEngine.loadCustomBgmFile(file);
        state.bgmId = 'custom-bgm';
        $('custom-bgm-name').textContent = res.name;
        renderBgmGrid();
        showToast(`已导入配乐：${res.name}`, 'success');
      } catch (err) {
        showToast('音乐解析失败：' + err.message, 'error');
      }
    });

    $('range-bgm-vol').addEventListener('input', e => {
      state.bgmVolume = parseInt(e.target.value, 10);
      $('val-bgm-vol').textContent = state.bgmVolume + '%';
      scheduleSaveProject();
    });
    $('toggle-ducking').addEventListener('change', e => {
      state.bgmDucking = e.target.checked;
      scheduleSaveProject();
    });

    document.querySelectorAll('#quality-segment .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.quality = Number(btn.dataset.quality);
        document.querySelectorAll('#quality-segment .seg-btn').forEach(b => b.classList.toggle('active', b === btn));
        updateCanvasResolutionAndLayout();
        scheduleSaveProject();
      });
    });
    document.querySelectorAll('#fps-segment .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.fps = Number(btn.dataset.fps);
        document.querySelectorAll('#fps-segment .seg-btn').forEach(b => b.classList.toggle('active', b === btn));
        updateCanvasResolutionAndLayout();
        scheduleSaveProject();
      });
    });

    const handleBatchFiles = async files => {
      const list = Array.from(files || []).filter(f => f.type.startsWith('image/') || f.type.startsWith('video/'));
      if (!list.length) return;
      let loaded = 0;
      for (let i = 0; i < state.scenes.length; i++) {
        const file = list[i % list.length];
        try {
          state.scenes[i].media = await loadMediaFile(file);
          loaded++;
        } catch (e) { /* skip */ }
      }
      if (state.renderMode === 'infographic') {
        state.renderMode = 'theme';
        updateRenderModeUI();
      }
      renderSceneList();
      drawCurrentFrame();
      showToast(`已匹配 ${loaded} 个分镜素材`, 'success');
    };

    $('input-batch-media').addEventListener('change', e => handleBatchFiles(e.target.files));
    const dz = $('media-dropzone');
    dz.addEventListener('dragover', e => { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', e => {
      e.preventDefault();
      dz.classList.remove('dragover');
      handleBatchFiles(e.dataTransfer.files);
    });

    $('btn-clear-media').addEventListener('click', () => {
      state.scenes.forEach(s => { s.media = null; });
      $('input-batch-media').value = '';
      renderSceneList();
      drawCurrentFrame();
      showToast('已清空素材');
    });

    $('range-scrim').addEventListener('input', e => {
      state.scrimOpacity = parseInt(e.target.value, 10);
      $('val-scrim').textContent = state.scrimOpacity + '%';
      drawCurrentFrame();
      scheduleSaveProject();
    });
    $('toggle-kenburns').addEventListener('change', e => {
      state.kenBurns = e.target.checked;
      drawCurrentFrame();
      scheduleSaveProject();
    });
    $('select-transition').addEventListener('change', e => {
      state.transition = e.target.value;
      scheduleSaveProject();
    });
    document.querySelectorAll('#sub-pos-segment .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.subtitlePosition = btn.dataset.subPos;
        document.querySelectorAll('#sub-pos-segment .seg-btn').forEach(b => b.classList.toggle('active', b === btn));
        drawCurrentFrame();
        scheduleSaveProject();
      });
    });
    $('range-font-size').addEventListener('input', e => {
      state.fontSizePct = parseInt(e.target.value, 10);
      $('val-font-size').textContent = state.fontSizePct + '%';
      drawCurrentFrame();
      scheduleSaveProject();
    });
    $('toggle-headline').addEventListener('change', e => {
      state.showHeadline = e.target.checked;
      $('headline-inputs').classList.toggle('hidden', !state.showHeadline);
      drawCurrentFrame();
      scheduleSaveProject();
    });
    $('input-headline').addEventListener('input', e => {
      state.headline = e.target.value;
      drawCurrentFrame();
      scheduleSaveProject();
    });
    $('input-subheadline').addEventListener('input', e => {
      state.subheadline = e.target.value;
      drawCurrentFrame();
      scheduleSaveProject();
    });
    $('toggle-waveform').addEventListener('change', e => {
      state.showWaveform = e.target.checked;
      drawCurrentFrame();
      scheduleSaveProject();
    });
    $('toggle-watermark').addEventListener('change', e => {
      state.showWatermark = e.target.checked;
      $('watermark-inputs').classList.toggle('hidden', !state.showWatermark);
      drawCurrentFrame();
      scheduleSaveProject();
    });
    $('input-watermark').addEventListener('input', e => {
      state.watermarkText = e.target.value;
      drawCurrentFrame();
      scheduleSaveProject();
    });

    $('btn-toggle-safe').addEventListener('click', () => {
      state.showSafeGuide = !state.showSafeGuide;
      $('btn-toggle-safe').classList.toggle('active', state.showSafeGuide);
      drawCurrentFrame();
    });
    $('btn-download-srt').addEventListener('click', downloadSRTFile);

    const togglePlay = () => (isPlaying ? stopPlayback() : startPlayback());
    $('btn-play-pause').addEventListener('click', togglePlay);
    $('canvas-center-play').addEventListener('click', togglePlay);
    previewCanvas.addEventListener('click', togglePlay);

    $('btn-restart').addEventListener('click', () => {
      const was = isPlaying;
      stopPlayback();
      currentTime = 0;
      drawCurrentFrame();
      if (was) startPlayback();
    });
    $('btn-prev-scene').addEventListener('click', () => jumpToScene(state.activeSceneIdx - 1));
    $('btn-next-scene').addEventListener('click', () => jumpToScene(state.activeSceneIdx + 1));

    $('timeline-scrubber').addEventListener('input', e => {
      const total = getTotalDuration();
      const pct = Number(e.target.value) / 1000;
      if (isPlaying) stopPlayback();
      currentTime = pct * total;
      drawCurrentFrame();
    });

    // 全局键盘快捷键（空格播放/暂停、Ctrl+Z 撤销、Ctrl+Y 重做）
    window.addEventListener('keydown', e => {
      if (!auth.getUser()) {
        if (isGuestMode && !['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target && e.target.tagName) || '')) {
          if (e.code === 'Space' || ((e.ctrlKey || e.metaKey) && ['z', 'y'].includes(e.key.toLowerCase()))) {
            e.preventDefault();
            promptGuestLogin(e.code === 'Space' ? '预览播放' : '撤销/重做');
          }
        }
        return;
      }
      const tag = (e.target && e.target.tagName) || '';
      const inInput = ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag);
      const modalOpen =
        !$('export-modal').classList.contains('hidden') ||
        !$('api-modal').classList.contains('hidden') ||
        !$('projects-modal').classList.contains('hidden');

      if (!inInput && !modalOpen && (e.ctrlKey || e.metaKey)) {
        if (e.key.toLowerCase() === 'z' && !e.shiftKey) {
          e.preventDefault();
          performUndo();
          return;
        }
        if (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey)) {
          e.preventDefault();
          performRedo();
          return;
        }
      }

      if (e.code === 'Space' && !inInput && tag !== 'BUTTON' && !modalOpen) {
        e.preventDefault();
        togglePlay();
      }
    });

    window.addEventListener('resize', () => {
      if (auth.getUser() || isGuestMode) updateCanvasResolutionAndLayout();
    });
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => {
        if (auth.getUser() || isGuestMode) updateCanvasResolutionAndLayout();
      });
      ro.observe(stageViewport);
    }

    $('btn-reset').addEventListener('click', () => applyTemplate('infographic-demo'));

    $('btn-open-export').addEventListener('click', openExportModal);
    $('btn-close-export').addEventListener('click', closeExportModal);
    $('btn-cancel-export-config').addEventListener('click', closeExportModal);
    $('btn-start-export').addEventListener('click', runVideoExport);
    $('btn-abort-export').addEventListener('click', () => {
      if (exportAbortCtrl) exportAbortCtrl.abort();
    });
    $('btn-export-again').addEventListener('click', () => {
      $('export-stage-done').classList.add('hidden');
      $('export-stage-config').classList.remove('hidden');
    });
    $('btn-result-srt').addEventListener('click', downloadSRTFile);

    $('btn-api-settings').addEventListener('click', openApiModal);
    $('btn-close-api').addEventListener('click', () => $('api-modal').classList.add('hidden'));

    $('api-img-provider').addEventListener('change', e => {
      const def = ns.IMAGE_PROVIDERS[e.target.value];
      if (def) {
        $('api-img-endpoint').value = e.target.value === 'pollinations' ? '' : def.endpoint;
        $('api-img-model').value = def.model;
      }
    });
    $('api-tts-provider').addEventListener('change', e => {
      const def = TTS_PROVIDER_DEFAULTS[e.target.value];
      if (def) {
        $('api-tts-endpoint').value = def.endpoint;
        $('api-tts-model').value = def.model;
      }
    });

    $('btn-save-api').addEventListener('click', () => {
      state.apiConfig = collectApiModalConfig();
      localStorage.setItem(API_STORAGE_KEY, JSON.stringify(state.apiConfig));
      if (hasCloudTtsReady(state.apiConfig) && state.ttsMode === 'browser') {
        state.ttsMode = 'cloud';
        document.querySelectorAll('#tts-mode-segment .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.ttsMode === 'cloud'));
      }
      updateTtsModeVisibility();
      updateApiStatusBadge();
      $('api-modal').classList.add('hidden');
      showToast(
        state.apiConfig.geminiKey
          ? 'Gemini 已配置，已自动开启真人多音色配音与 0.5K 省额度生图'
          : '接口配置已保存',
        'success'
      );
    });
    $('btn-clear-api').addEventListener('click', () => {
      localStorage.removeItem(API_STORAGE_KEY);
      state.apiConfig = loadApiConfig();
      openApiModal();
      updateTtsModeVisibility();
      updateApiStatusBadge();
      showToast('已清除本地接口配置');
    });
    $('btn-test-tts-api').addEventListener('click', async () => {
      const cfg = collectApiModalConfig();
      const vp = TPL.VOICE_PROFILES.find(v => v.id === state.voiceId) || TPL.VOICE_PROFILES[0];
      try {
        showToast(`正在试听真人音色「${vp.name}」...`);
        const buf = await audioEngine.synthesizeCloudTTS(`你好，我是${vp.name}。絮帧真人配音已连接成功，声音自然清晰。`, vp, 1.0, cfg);
        audioEngine.playBuffer(buf, 1.0);
        showToast('试听成功，已播放真人感配音', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  /* ========================================================================
     启动引导：恢复云端或本地会话，未登录则显示独立登录/注册门禁页
     ======================================================================== */
  audioEngine.onVoicesLoaded = voices => {
    populateSystemVoiceSelect(voices);
    updateVoiceDiversityBanner();
  };
  populateSystemVoiceSelect(audioEngine.systemVoices.length ? audioEngine.systemVoices : []);

  bindAuthEvents();
  updateFirstVisitHint();

  (async function boot() {
    if (ns.Telemetry) ns.Telemetry.init('/');
    const existingUser = await auth.restore();
    if (existingUser) {
      if (auth.isCloud) {
        await auth.syncFromCloud();
      }
      enterStudioForUser(existingUser);
    } else {
      $('auth-screen').classList.remove('hidden');
      $('studio-shell').classList.add('hidden');
    }
  })();
})(window.MCP);
