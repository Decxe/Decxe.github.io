/* ==========================================================================
   秒成片 · 主控应用逻辑（状态管理、实时预览同步、交互绑定、草稿持久化）
   ========================================================================== */

(function (ns) {
  'use strict';

  const STORAGE_KEY = 'mcp_studio_draft_v1';
  const API_STORAGE_KEY = 'mcp_studio_api_v1';

  const TPL = ns.TEMPLATES;
  const audioEngine = new ns.AudioEngine();
  const renderer = new ns.VideoRenderer();

  /** 默认工作台状态 */
  function createDefaultState() {
    const t = TPL.SCRIPT_TEMPLATES['viral-hook'];
    return {
      activeTemplate: 'viral-hook',
      fullScript: t.script,
      scenes: TPL.smartSplitScript(t.script, 1.05),
      activeSceneIdx: 0,

      // 音频与音色
      ttsMode: 'browser', // 'browser' | 'cloud' | 'custom'
      voiceId: t.voiceId,
      sysVoiceOverride: 'auto',
      voiceRate: 1.05,
      voicePitch: 1.0,
      voiceVolume: 100,
      bgmId: t.bgmId,
      bgmVolume: 35,
      bgmDucking: true,

      // 画幅与视觉
      ratio: t.ratio,
      quality: 720,
      fps: 30,
      themeId: t.theme,
      kenBurns: true,
      scrimOpacity: 42,
      transition: t.transition,
      subtitleStyle: t.subtitleStyle,
      subtitlePosition: 'bottom',
      fontSizePct: 100,

      // 标题、声波与水印
      showHeadline: true,
      headline: t.headline,
      subheadline: t.subheadline,
      showWaveform: true,
      showWatermark: true,
      watermarkText: '@秒成片工坊',
      showSafeGuide: false,

      // 可选云端 AI 配置
      apiConfig: loadApiConfig()
    };
  }

  function loadApiConfig() {
    try {
      const raw = localStorage.getItem(API_STORAGE_KEY);
      if (raw) return JSON.parse(raw);
    } catch (e) { /* ignore */ }
    return {
      ttsProvider: 'siliconflow',
      ttsEndpoint: 'https://api.siliconflow.cn/v1/audio/speech',
      ttsModel: 'FunAudioLLM/CosyVoice2-0.5B',
      ttsKey: '',
      ttsVoiceOverride: '',
      llmEndpoint: 'https://api.siliconflow.cn/v1/chat/completions',
      llmModel: 'Qwen/Qwen2.5-7B-Instruct',
      llmKey: ''
    };
  }

  function loadSavedDraft() {
    const def = createDefaultState();
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return def;
      const saved = JSON.parse(raw);
      if (!saved || !Array.isArray(saved.scenes) || !saved.scenes.length) return def;
      return {
        ...def,
        ...saved,
        scenes: saved.scenes.map(s => ({ ...s, media: null })),
        apiConfig: loadApiConfig()
      };
    } catch (e) {
      return def;
    }
  }

  let state = loadSavedDraft();

  // 实时播放控制变量
  let isPlaying = false;
  let currentTime = 0;
  let playStartWall = 0;
  let playStartOffset = 0;
  let rafHandle = null;
  let lastPreviewSpokenIdx = -1;
  let liveBgmHandle = null;
  let liveVoiceNode = null;
  let exportAbortCtrl = null;
  let lastExportUrl = null;
  let isMicRecording = false;

  // DOM 快捷引用
  const $ = id => document.getElementById(id);

  const previewCanvas = $('preview-canvas');
  const canvasFrame = $('canvas-frame');
  const stageViewport = $('stage-viewport');

  /* ========================================================================
     辅助工具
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

  let saveTimer = null;
  function scheduleSaveDraft() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        const toSave = {
          ...state,
          apiConfig: undefined,
          scenes: state.scenes.map(s => ({ id: s.id, text: s.text, duration: s.duration }))
        };
        localStorage.setItem(STORAGE_KEY, JSON.stringify(toSave));
      } catch (e) { /* ignore quota */ }
    }, 400);
  }

  /* ========================================================================
     画布尺寸自适应与静态帧刷新
     ======================================================================== */
  function updateCanvasResolutionAndLayout() {
    const ratioObj = TPL.ASPECT_RATIOS.find(r => r.id === state.ratio) || TPL.ASPECT_RATIOS[0];
    // 预览画布使用 720p 基准渲染以保证 60fps 流畅度，导出时使用真实选定分辨率 (720P / 1080P)
    const [pW, pH] = ratioObj.dims[720];
    const [eW, eH] = ratioObj.dims[state.quality] || ratioObj.dims[720];

    if (previewCanvas.width !== pW || previewCanvas.height !== pH) {
      previewCanvas.width = pW;
      previewCanvas.height = pH;
    }

    // 计算适合视口的最大等比例外框（canvas-frame 为绝对定位，测量 clientWidth/Height 永不产生收缩反馈环）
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

    // 更新状态栏角标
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
    $('stage-dur-tag').textContent = `总时长 ${total.toFixed(1)}s`;
    $('active-scene-indicator').textContent = `镜 ${loc.index + 1} / ${Math.max(1, state.scenes.length)}`;

    const pct = total > 0 ? (currentTime / total) * 100 : 0;
    $('timeline-scrubber').value = Math.round(pct * 10);
    $('timeline-playhead').style.left = pct.toFixed(2) + '%';

    // 同步高亮时间轴分镜块
    if (state.activeSceneIdx !== loc.index) {
      state.activeSceneIdx = loc.index;
      highlightActiveSceneUI(loc.index);
    }
  }

  function highlightActiveSceneUI(idx) {
    document.querySelectorAll('.tl-block').forEach((el, i) => {
      el.classList.toggle('active', i === idx);
    });
    document.querySelectorAll('.scene-card').forEach((el, i) => {
      el.classList.toggle('active', i === idx);
    });
  }

  /* ========================================================================
     实时播放控制（画面 + 语音 + BGM 联动）
     ======================================================================== */
  function startPlayback() {
    if (!state.scenes.length) {
      showToast('请先输入文案或添加分镜', 'error');
      return;
    }
    const total = getTotalDuration();
    if (currentTime >= total - 0.05) {
      currentTime = 0;
    }

    audioEngine.stopPreviewBGM();
    $('btn-preview-bgm').textContent = '试听配乐';

    isPlaying = true;
    playStartWall = performance.now();
    playStartOffset = currentTime;
    lastPreviewSpokenIdx = -1;

    $('ico-play').classList.add('hidden');
    $('ico-pause').classList.remove('hidden');
    canvasFrame.classList.add('playing');

    // 启动预览 BGM
    const ctx = audioEngine.getAudioContext();
    const remain = Math.max(0.2, total - currentTime);
    if (state.bgmId !== 'none') {
      liveBgmHandle = audioEngine.scheduleBGM(
        ctx,
        ctx.destination,
        state.bgmId,
        ctx.currentTime + 0.03,
        remain,
        state.bgmVolume / 100,
        state.bgmDucking,
        true
      );
    }

    // 启动自定义本地人声预览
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

    // 启动视频素材播放
    state.scenes.forEach(sc => {
      if (sc.media && sc.media.type === 'video' && sc.media.el) {
        sc.media.el.muted = true;
        sc.media.el.loop = true;
        sc.media.el.play().catch(() => {});
      }
    });

    const tick = () => {
      if (!isPlaying) return;
      const elapsed = (performance.now() - playStartWall) / 1000;
      currentTime = playStartOffset + elapsed;
      const tot = getTotalDuration();

      if (currentTime >= tot) {
        currentTime = tot;
        drawCurrentFrame();
        stopPlayback();
        return;
      }

      // 分镜切换时自动朗读本镜台词
      const loc = renderer.locateScene(state.scenes, currentTime);
      if (loc.index !== lastPreviewSpokenIdx) {
        lastPreviewSpokenIdx = loc.index;
        triggerScenePreviewVoice(state.scenes[loc.index]);
      }

      drawCurrentFrame();
      rafHandle = requestAnimationFrame(tick);
    };

    rafHandle = requestAnimationFrame(tick);
  }

  function triggerScenePreviewVoice(scene) {
    if (!scene || !scene.text || state.voiceVolume <= 0) return;
    const profile = TPL.VOICE_PROFILES.find(v => v.id === state.voiceId) || TPL.VOICE_PROFILES[0];

    if (state.ttsMode === 'browser') {
      audioEngine.speakBrowser(scene.text, profile, {
        rate: state.voiceRate,
        pitch: state.voicePitch,
        volume: state.voiceVolume / 100,
        sysVoiceOverride: state.sysVoiceOverride
      });
    } else if (state.ttsMode === 'cloud' && state.apiConfig && state.apiConfig.ttsKey) {
      audioEngine
        .synthesizeCloudTTS(scene.text, profile, state.voiceRate, state.apiConfig)
        .then(buf => {
          if (isPlaying && buf) {
            if (liveVoiceNode) { try { liveVoiceNode.stop(); } catch (e) { /* ignore */ } }
            liveVoiceNode = audioEngine.playBuffer(buf, state.voiceVolume / 100);
          }
        })
        .catch(() => { /* fallback silently during live scrub */ });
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
     UI 列表渲染函数
     ======================================================================== */
  function updateScriptMetrics() {
    const pure = (state.fullScript || '').replace(/[\s*]/g, '');
    const total = getTotalDuration();
    $('script-char-count').textContent = `${pure.length} 字`;
    $('script-est-duration').textContent = `预计 ${total.toFixed(1)} 秒`;
    $('scene-count-pill').textContent = `${state.scenes.length} 镜`;
  }

  function renderTimelineBlocks() {
    const wrap = $('timeline-blocks');
    wrap.innerHTML = '';
    const total = getTotalDuration() || 1;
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

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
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
        : `<span>跟随全局视觉主题</span>`;

      card.innerHTML = `
        <div class="scene-card-head">
          <button class="scene-idx-btn" data-action="jump" type="button">镜 ${String(idx + 1).padStart(2, '0')}</button>
          <div class="scene-card-tools">
            <label class="scene-dur-wrap" title="分镜持续时长(秒)">
              <input class="scene-dur-input" type="number" min="1" max="20" step="0.5" value="${sc.duration}" />
              <span>s</span>
            </label>
            <button class="mini-icon-btn" data-action="up" type="button" title="上移" ${idx === 0 ? 'disabled' : ''}>↑</button>
            <button class="mini-icon-btn" data-action="down" type="button" title="下移" ${idx === state.scenes.length - 1 ? 'disabled' : ''}>↓</button>
            <button class="mini-icon-btn danger" data-action="del" type="button" title="删除分镜">✕</button>
          </div>
        </div>
        <textarea class="scene-text-input" rows="2">${escapeHtml(sc.text)}</textarea>
        <div class="scene-media-bar">
          <div class="scene-media-tag">${mediaHtml}</div>
          <label class="btn btn-ghost btn-xs upload-btn-label">
            <span>${sc.media ? '替换画面' : '+ 换背景图/视频'}</span>
            <input type="file" accept="image/*,video/*" hidden />
          </label>
        </div>
      `;

      // 点击跳到该镜头
      card.querySelector('[data-action="jump"]').addEventListener('click', () => jumpToScene(idx));

      // 修改分镜文案
      const txtEl = card.querySelector('.scene-text-input');
      txtEl.addEventListener('input', () => {
        sc.text = txtEl.value;
        state.fullScript = state.scenes.map(s => s.text).join('\n');
        $('input-full-script').value = state.fullScript;
        renderTimelineBlocks();
        scheduleSaveDraft();
      });
      txtEl.addEventListener('focus', () => {
        if (!isPlaying) jumpToScene(idx);
      });

      // 修改分镜时长
      const durEl = card.querySelector('.scene-dur-input');
      durEl.addEventListener('change', () => {
        const v = Math.max(1, Math.min(20, parseFloat(durEl.value) || 3));
        sc.duration = Math.round(v * 10) / 10;
        durEl.value = sc.duration;
        renderTimelineBlocks();
        scheduleSaveDraft();
      });

      // 上移/下移/删除
      card.querySelector('[data-action="up"]').addEventListener('click', () => {
        if (idx <= 0) return;
        [state.scenes[idx - 1], state.scenes[idx]] = [state.scenes[idx], state.scenes[idx - 1]];
        syncScriptFromScenes();
        renderSceneList();
        renderTimelineBlocks();
        scheduleSaveDraft();
      });
      card.querySelector('[data-action="down"]').addEventListener('click', () => {
        if (idx >= state.scenes.length - 1) return;
        [state.scenes[idx + 1], state.scenes[idx]] = [state.scenes[idx], state.scenes[idx + 1]];
        syncScriptFromScenes();
        renderSceneList();
        renderTimelineBlocks();
        scheduleSaveDraft();
      });
      card.querySelector('[data-action="del"]').addEventListener('click', () => {
        if (state.scenes.length <= 1) {
          showToast('至少需要保留 1 个分镜', 'error');
          return;
        }
        state.scenes.splice(idx, 1);
        syncScriptFromScenes();
        renderSceneList();
        renderTimelineBlocks();
        scheduleSaveDraft();
      });

      // 清除单镜素材
      const clearMediaBtn = card.querySelector('[data-action="clear-media"]');
      if (clearMediaBtn) {
        clearMediaBtn.addEventListener('click', () => {
          sc.media = null;
          renderSceneList();
          drawCurrentFrame();
          updateClearMediaButton();
        });
      }

      // 上传单镜图片/视频
      const fileInput = card.querySelector('input[type="file"]');
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;
        try {
          sc.media = await loadMediaFile(file);
          renderSceneList();
          updateClearMediaButton();
          jumpToScene(idx);
          showToast(`已为镜 ${idx + 1} 替换画面素材`, 'success');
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

  /** 加载用户图片/视频素材为可渲染 DOM 元素 */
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
          // 截取缩略图
          const tc = document.createElement('canvas');
          tc.width = 96;
          tc.height = 96;
          try {
            tc.getContext('2d').drawImage(video, 0, 0, 96, 96);
          } catch (e) { /* ignore */ }
          resolve({
            type: 'video',
            url,
            thumbUrl: tc.toDataURL('image/jpeg', 0.7),
            name: file.name,
            el: video
          });
        };
        video.onerror = () => reject(new Error('无法解码视频文件'));
      } else {
        const img = new Image();
        img.onload = () => {
          resolve({
            type: 'image',
            url,
            thumbUrl: url,
            name: file.name,
            el: img
          });
        };
        img.onerror = () => reject(new Error('无法读取图片文件'));
        img.src = url;
      }
    });
  }

  /** 渲染音色选择卡片 */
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
        scheduleSaveDraft();
      });

      card.querySelector('.voice-try-btn').addEventListener('click', async e => {
        e.stopPropagation();
        if (state.ttsMode === 'cloud') {
          try {
            showToast(`正在调用云端音色试听「${vp.name}」...`);
            const buf = await audioEngine.synthesizeCloudTTS(vp.sample, vp, state.voiceRate, state.apiConfig);
            audioEngine.playBuffer(buf, state.voiceVolume / 100);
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

  /** 渲染系统底层语音下拉框 */
  function populateSystemVoiceSelect(voices) {
    const sel = $('select-sys-voice');
    sel.innerHTML = '<option value="auto">智能匹配最佳神经网络音色（推荐）</option>';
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

  /** 渲染 BGM 预设卡片 */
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
        scheduleSaveDraft();
      });
      grid.appendChild(card);
    });
  }

  /** 渲染 5 种视频画幅卡片 */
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
        scheduleSaveDraft();
        showToast(`画幅已切换为 ${r.label} (${r.sub})`, 'success');
      });
      grid.appendChild(card);
    });
  }

  /** 渲染 8 种动态视觉主题 */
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
        scheduleSaveDraft();
      });
      grid.appendChild(card);
    });
  }

  /** 渲染字幕花字风格按钮 */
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
        scheduleSaveDraft();
      });
      grid.appendChild(btn);
    });
  }

  /** 将当前 state 完整同步回所有表单控件 */
  function syncFormFromState() {
    $('input-full-script').value = state.fullScript;

    // 音频模式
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

    // 视觉画幅与参数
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

    // 模板按钮高亮
    document.querySelectorAll('.tpl-pill').forEach(p => {
      p.classList.toggle('active', p.dataset.template === state.activeTemplate);
    });

    updateApiStatusBadge();
    renderSceneList();
    renderVoiceGrid();
    renderBgmGrid();
    renderRatioGrid();
    renderThemeGrid();
    renderSubtitleStyleGrid();
    updateCanvasResolutionAndLayout();
  }

  function updateTtsModeVisibility() {
    const mode = state.ttsMode;
    $('voice-selector-card').classList.toggle('hidden', mode === 'custom');
    $('custom-voice-card').classList.toggle('hidden', mode !== 'custom');
    $('system-voice-override-box').classList.toggle('hidden', mode !== 'browser');

    const hintMap = {
      browser: '内置免费引擎：即时调用浏览器/系统神经网络中文语音试听；导出时可选「同步捕获系统人声」或极速纯配乐导出。',
      cloud: 'AI 云端音色：直接调用硅基流动 / OpenAI / Azure 合成高清音频并精准对齐每个镜头，无弹窗自动混音写入导出视频！',
      custom: '自定义人声：用麦克风现场配音或导入本地 MP3/WAV 旁白，自动与 BGM 混音写入导出的高清视频。'
    };
    $('tts-mode-hint').textContent = hintMap[mode] || '';
  }

  function updateApiStatusBadge() {
    const hasTts = !!(state.apiConfig && state.apiConfig.ttsKey);
    const hasLlm = !!(state.apiConfig && (state.apiConfig.llmKey || state.apiConfig.ttsKey) && state.apiConfig.llmEndpoint);
    $('api-status-dot').classList.toggle('connected', hasTts);
    $('llm-mode-badge').textContent = hasLlm ? '已接入云端大模型' : '内置智能生成';
  }

  /* ========================================================================
     一键模板 & AI 文案生成
     ======================================================================== */
  function applyTemplate(tplKey) {
    const t = TPL.SCRIPT_TEMPLATES[tplKey];
    if (!t) return;
    stopPlayback();
    state.activeTemplate = tplKey;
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
    state.activeSceneIdx = 0;
    currentTime = 0;
    syncFormFromState();
    scheduleSaveDraft();
    showToast('已应用爆款模板，点击播放即可预览！', 'success');
  }

  async function handleGenerateScript() {
    const topic = $('input-topic').value.trim();
    if (!topic) {
      showToast('请先输入一个视频主题，例如：春季露营、效率工具', 'error');
      $('input-topic').focus();
      return;
    }

    const btn = $('btn-gen-script');
    const api = state.apiConfig;
    const llmKey = (api && (api.llmKey || api.ttsKey)) || '';

    // 若配置了 LLM API 则调用大模型生成；否则使用本地智能生成器
    if (llmKey && api.llmEndpoint) {
      btn.disabled = true;
      btn.textContent = 'AI创作中...';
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
                content: '你是爆款短视频文案专家。请根据用户主题写一段 4~5 句的高留存口播文案，每句一行，字数控制在 15~24 字，并在每句最关键的 1 个词两侧用星号 *重点词* 标出。只返回文案本身，不要编号和多余解释。'
              },
              { role: 'user', content: `视频主题：${topic}` }
            ],
            temperature: 0.75
          })
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        const content = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
        if (!content) throw new Error('模型返回内容为空');
        state.fullScript = content.trim();
        state.headline = topic.length <= 14 ? topic : topic.slice(0, 14);
        state.scenes = TPL.smartSplitScript(state.fullScript, state.voiceRate);
        currentTime = 0;
        syncFormFromState();
        scheduleSaveDraft();
        showToast('云端 AI 已为你生成爆款分镜文案！', 'success');
        return;
      } catch (err) {
        showToast('云端模型暂不可用，已切换本地智能生成', 'info');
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
      state.themeId = local.theme;
      state.bgmId = local.bgmId;
      state.scenes = TPL.smartSplitScript(local.script, state.voiceRate);
      currentTime = 0;
      syncFormFromState();
      scheduleSaveDraft();
      showToast(`已生成「${topic}」结构化分镜文案！`, 'success');
    }
  }

  /* ========================================================================
     导出弹窗与真实成片流程
     ======================================================================== */
  function openExportModal() {
    stopPlayback();
    const ratioObj = TPL.ASPECT_RATIOS.find(r => r.id === state.ratio) || TPL.ASPECT_RATIOS[0];
    const [W, H] = ratioObj.dims[state.quality] || ratioObj.dims[720];
    const total = getTotalDuration();
    const voiceObj = TPL.VOICE_PROFILES.find(v => v.id === state.voiceId) || TPL.VOICE_PROFILES[0];
    const bgmObj = TPL.BGM_PRESETS.find(b => b.id === state.bgmId);
    const bgmLabel = state.bgmId === 'custom-bgm' ? '本地上传配乐' : (bgmObj ? bgmObj.name : '无');

    const voiceModeLabel = state.ttsMode === 'cloud'
      ? `云端 AI (${voiceObj.name})`
      : state.ttsMode === 'custom'
        ? (audioEngine.customVoiceBuffer ? '自定义人声配音' : '未上传人声')
        : `内置免费 (${voiceObj.name})`;

    $('export-summary-grid').innerHTML = `
      <div class="summary-item"><div class="summary-label">视频画幅 & 分辨率</div><div class="summary-val">${ratioObj.label} · ${W}×${H}</div></div>
      <div class="summary-item"><div class="summary-label">总时长 & 帧率</div><div class="summary-val">${total.toFixed(1)} 秒 · ${state.fps} FPS</div></div>
      <div class="summary-item"><div class="summary-label">配音音色方案</div><div class="summary-val">${escapeHtml(voiceModeLabel)}</div></div>
      <div class="summary-item"><div class="summary-label">背景音乐 & 分镜数</div><div class="summary-val">${escapeHtml(bgmLabel)} · ${state.scenes.length} 镜</div></div>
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
    const vid = $('export-result-video');
    vid.pause();
  }

  async function runVideoExport() {
    if (state.ttsMode === 'cloud' && (!state.apiConfig || !state.apiConfig.ttsKey)) {
      showToast('请先在顶部「AI 引擎」中填写云端 TTS API Key，或切换为内置音色', 'error');
      return;
    }

    const radio = document.querySelector('input[name="browserExportAudio"]:checked');
    const browserAudioMode = radio ? radio.value : 'bgm-only';

    $('export-stage-config').classList.add('hidden');
    $('export-stage-progress').classList.remove('hidden');
    $('export-stage-done').classList.add('hidden');
    $('export-percent-text').textContent = '0%';
    $('export-progress-fill').style.width = '0%';
    $('export-status-text').textContent = '准备渲染中...';

    exportAbortCtrl = new AbortController();

    try {
      const result = await renderer.exportVideo(state, audioEngine, {
        browserAudioMode,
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
      vid.load();

      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      const filename = `秒成片_${state.ratio.replace(':', 'x')}_${stamp}.${result.ext}`;
      const dlBtn = $('btn-download-video');
      dlBtn.href = result.url;
      dlBtn.download = filename;

      $('export-result-meta').innerHTML = `
        <span class="info-pill info-pill-accent">格式: ${result.ext.toUpperCase()}</span>
        <span class="info-pill">分辨率: ${result.width}×${result.height}</span>
        <span class="info-pill">时长: ${result.duration.toFixed(1)}s</span>
        <span class="info-pill">体积: ${formatBytes(result.sizeBytes)}</span>
      `;

      $('export-stage-progress').classList.add('hidden');
      $('export-stage-done').classList.remove('hidden');
      showToast('高清成片已生成！', 'success');
    } catch (err) {
      exportAbortCtrl = null;
      if (err && err.message === 'ABORTED') {
        showToast('已取消视频导出', 'info');
      } else {
        showToast('视频导出失败：' + (err.message || err), 'error');
      }
      $('export-stage-progress').classList.add('hidden');
      $('export-stage-config').classList.remove('hidden');
    }
  }

  function downloadSRTFile() {
    const srt = renderer.generateSRT(state.scenes);
    const blob = new Blob(['\uFEFF' + srt], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `秒成片字幕_${Date.now()}.srt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('已导出标准 .SRT 字幕文件', 'success');
  }

  /* ========================================================================
     AI 增强配置弹窗
     ======================================================================== */
  const PROVIDER_DEFAULTS = {
    siliconflow: {
      endpoint: 'https://api.siliconflow.cn/v1/audio/speech',
      model: 'FunAudioLLM/CosyVoice2-0.5B'
    },
    openai: {
      endpoint: 'https://api.openai.com/v1/audio/speech',
      model: 'tts-1'
    },
    azure: {
      endpoint: '',
      model: 'eastasia'
    },
    custom: {
      endpoint: '',
      model: 'tts-1'
    }
  };

  function openApiModal() {
    const cfg = state.apiConfig || loadApiConfig();
    $('api-tts-provider').value = cfg.ttsProvider || 'siliconflow';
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
    return {
      ttsProvider: $('api-tts-provider').value,
      ttsModel: $('api-tts-model').value.trim(),
      ttsEndpoint: $('api-tts-endpoint').value.trim(),
      ttsKey: $('api-tts-key').value.trim(),
      ttsVoiceOverride: $('api-tts-voice-override').value.trim(),
      llmEndpoint: $('api-llm-endpoint').value.trim(),
      llmModel: $('api-llm-model').value.trim(),
      llmKey: $('api-llm-key').value.trim()
    };
  }

  /* ========================================================================
     事件绑定初始化
     ======================================================================== */
  function bindEvents() {
    // 顶部爆款模板快捷切换
    document.querySelectorAll('.tpl-pill').forEach(btn => {
      btn.addEventListener('click', () => applyTemplate(btn.dataset.template));
    });

    // 左侧标签栏切换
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

    // 一句话灵感生成文案
    $('btn-gen-script').addEventListener('click', handleGenerateScript);
    $('input-topic').addEventListener('keydown', e => {
      if (e.key === 'Enter') handleGenerateScript();
    });

    // 总文案输入 & 智能分镜拆分
    $('input-full-script').addEventListener('input', e => {
      state.fullScript = e.target.value;
      updateScriptMetrics();
      scheduleSaveDraft();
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
      state.activeSceneIdx = 0;
      currentTime = 0;
      renderSceneList();
      scheduleSaveDraft();
      showToast(`已智能拆分为 ${nextScenes.length} 个分镜`, 'success');
    });

    // 新增分镜
    $('btn-add-scene').addEventListener('click', () => {
      state.scenes.push({
        id: 'sc_' + Date.now(),
        text: '在这里输入新的*分镜台词*...',
        duration: 3.0,
        media: null
      });
      syncScriptFromScenes();
      renderSceneList();
      jumpToScene(state.scenes.length - 1);
      scheduleSaveDraft();
    });

    // 配音模式切换
    document.querySelectorAll('#tts-mode-segment .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.ttsMode = btn.dataset.ttsMode;
        document.querySelectorAll('#tts-mode-segment .seg-btn').forEach(b => {
          b.classList.toggle('active', b === btn);
        });
        updateTtsModeVisibility();
        scheduleSaveDraft();
        if (state.ttsMode === 'cloud' && (!state.apiConfig || !state.apiConfig.ttsKey)) {
          showToast('提示：请点击顶部「AI 引擎」填入云端 TTS Key 以激活云端配音');
        }
      });
    });

    // 系统底层语音下拉选择
    $('select-sys-voice').addEventListener('change', e => {
      state.sysVoiceOverride = e.target.value;
      scheduleSaveDraft();
    });

    // 语音参数滑块
    $('range-rate').addEventListener('input', e => {
      state.voiceRate = parseFloat(e.target.value);
      $('val-rate').textContent = state.voiceRate.toFixed(2) + 'x';
      scheduleSaveDraft();
    });
    $('range-pitch').addEventListener('input', e => {
      state.voicePitch = parseFloat(e.target.value);
      $('val-pitch').textContent = state.voicePitch.toFixed(2);
      scheduleSaveDraft();
    });
    $('range-voice-vol').addEventListener('input', e => {
      state.voiceVolume = parseInt(e.target.value, 10);
      $('val-voice-vol').textContent = state.voiceVolume + '%';
      scheduleSaveDraft();
    });

    // 自定义配音：上传与麦克风录音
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
        showToast('自定义配音加载成功！导出时将自动写入视频', 'success');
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
          showToast('麦克风录音已开始，请朗读文案');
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
          showToast(`录音完成 (${res.duration.toFixed(1)}秒)，已就绪！`, 'success');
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

    // BGM 试听、上传与音量
    $('btn-preview-bgm').addEventListener('click', () => {
      if (state.bgmId === 'none') {
        showToast('当前选择了「无背景音乐」，请先选一种曲风');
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
        showToast(`已导入本地配乐：${res.name}`, 'success');
      } catch (err) {
        showToast('音乐解析失败：' + err.message, 'error');
      }
    });

    $('range-bgm-vol').addEventListener('input', e => {
      state.bgmVolume = parseInt(e.target.value, 10);
      $('val-bgm-vol').textContent = state.bgmVolume + '%';
      scheduleSaveDraft();
    });
    $('toggle-ducking').addEventListener('change', e => {
      state.bgmDucking = e.target.checked;
      scheduleSaveDraft();
    });

    // 清晰度 & 帧率
    document.querySelectorAll('#quality-segment .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.quality = Number(btn.dataset.quality);
        document.querySelectorAll('#quality-segment .seg-btn').forEach(b => b.classList.toggle('active', b === btn));
        updateCanvasResolutionAndLayout();
        scheduleSaveDraft();
      });
    });
    document.querySelectorAll('#fps-segment .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.fps = Number(btn.dataset.fps);
        document.querySelectorAll('#fps-segment .seg-btn').forEach(b => b.classList.toggle('active', b === btn));
        updateCanvasResolutionAndLayout();
        scheduleSaveDraft();
      });
    });

    // 批量导入素材（点选 + 拖拽）
    const handleBatchFiles = async files => {
      const list = Array.from(files || []).filter(f => f.type.startsWith('image/') || f.type.startsWith('video/'));
      if (!list.length) return;
      let loaded = 0;
      for (let i = 0; i < state.scenes.length; i++) {
        const file = list[i % list.length];
        try {
          state.scenes[i].media = await loadMediaFile(file);
          loaded++;
        } catch (e) { /* skip invalid */ }
      }
      renderSceneList();
      drawCurrentFrame();
      showToast(`已自动将 ${list.length} 个素材匹配至全部 ${loaded} 个分镜！`, 'success');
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
      showToast('已清空所有自定义画面素材');
    });

    // 遮罩、运镜、转场、字幕位置、字号、标题、声波、水印
    $('range-scrim').addEventListener('input', e => {
      state.scrimOpacity = parseInt(e.target.value, 10);
      $('val-scrim').textContent = state.scrimOpacity + '%';
      drawCurrentFrame();
      scheduleSaveDraft();
    });
    $('toggle-kenburns').addEventListener('change', e => {
      state.kenBurns = e.target.checked;
      drawCurrentFrame();
      scheduleSaveDraft();
    });
    $('select-transition').addEventListener('change', e => {
      state.transition = e.target.value;
      scheduleSaveDraft();
    });
    document.querySelectorAll('#sub-pos-segment .seg-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        state.subtitlePosition = btn.dataset.subPos;
        document.querySelectorAll('#sub-pos-segment .seg-btn').forEach(b => b.classList.toggle('active', b === btn));
        drawCurrentFrame();
        scheduleSaveDraft();
      });
    });
    $('range-font-size').addEventListener('input', e => {
      state.fontSizePct = parseInt(e.target.value, 10);
      $('val-font-size').textContent = state.fontSizePct + '%';
      drawCurrentFrame();
      scheduleSaveDraft();
    });
    $('toggle-headline').addEventListener('change', e => {
      state.showHeadline = e.target.checked;
      $('headline-inputs').classList.toggle('hidden', !state.showHeadline);
      drawCurrentFrame();
      scheduleSaveDraft();
    });
    $('input-headline').addEventListener('input', e => {
      state.headline = e.target.value;
      drawCurrentFrame();
      scheduleSaveDraft();
    });
    $('input-subheadline').addEventListener('input', e => {
      state.subheadline = e.target.value;
      drawCurrentFrame();
      scheduleSaveDraft();
    });
    $('toggle-waveform').addEventListener('change', e => {
      state.showWaveform = e.target.checked;
      drawCurrentFrame();
      scheduleSaveDraft();
    });
    $('toggle-watermark').addEventListener('change', e => {
      state.showWatermark = e.target.checked;
      $('watermark-inputs').classList.toggle('hidden', !state.showWatermark);
      drawCurrentFrame();
      scheduleSaveDraft();
    });
    $('input-watermark').addEventListener('input', e => {
      state.watermarkText = e.target.value;
      drawCurrentFrame();
      scheduleSaveDraft();
    });

    // 舞台工具栏：安全区参考线 & 导出 SRT
    $('btn-toggle-safe').addEventListener('click', () => {
      state.showSafeGuide = !state.showSafeGuide;
      $('btn-toggle-safe').classList.toggle('active', state.showSafeGuide);
      drawCurrentFrame();
    });
    $('btn-download-srt').addEventListener('click', downloadSRTFile);

    // 播放器控制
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

    // 空格键快捷播放/暂停
    window.addEventListener('keydown', e => {
      if (e.code !== 'Space') return;
      const tag = (e.target && e.target.tagName) || '';
      if (['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(tag)) return;
      if (!$('export-modal').classList.contains('hidden') || !$('api-modal').classList.contains('hidden')) return;
      e.preventDefault();
      togglePlay();
    });

    // 窗口及舞台视口尺寸变化自动重算预览画布大小
    window.addEventListener('resize', () => updateCanvasResolutionAndLayout());
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => updateCanvasResolutionAndLayout());
      ro.observe(stageViewport);
    }

    // 重置草稿
    $('btn-reset').addEventListener('click', () => {
      stopPlayback();
      localStorage.removeItem(STORAGE_KEY);
      state = createDefaultState();
      currentTime = 0;
      syncFormFromState();
      showToast('已重置为默认爆款模板', 'success');
    });

    // 导出弹窗控制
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

    // AI 引擎配置弹窗
    $('btn-api-settings').addEventListener('click', openApiModal);
    $('btn-close-api').addEventListener('click', () => $('api-modal').classList.add('hidden'));
    $('api-tts-provider').addEventListener('change', e => {
      const def = PROVIDER_DEFAULTS[e.target.value];
      if (def) {
        $('api-tts-endpoint').value = def.endpoint;
        $('api-tts-model').value = def.model;
      }
    });
    $('btn-save-api').addEventListener('click', () => {
      state.apiConfig = collectApiModalConfig();
      localStorage.setItem(API_STORAGE_KEY, JSON.stringify(state.apiConfig));
      updateApiStatusBadge();
      $('api-modal').classList.add('hidden');
      showToast('AI 增强配置已保存在本地浏览器', 'success');
    });
    $('btn-clear-api').addEventListener('click', () => {
      localStorage.removeItem(API_STORAGE_KEY);
      state.apiConfig = loadApiConfig();
      openApiModal();
      updateApiStatusBadge();
      showToast('已清除本地 API 配置');
    });
    $('btn-test-tts-api').addEventListener('click', async () => {
      const cfg = collectApiModalConfig();
      const vp = TPL.VOICE_PROFILES.find(v => v.id === state.voiceId) || TPL.VOICE_PROFILES[0];
      try {
        showToast('正在请求云端 AI 语音合成测试...');
        const buf = await audioEngine.synthesizeCloudTTS('秒成片云端音色连接成功，声音清晰自然！', vp, 1.0, cfg);
        audioEngine.playBuffer(buf, 1.0);
        showToast('测试成功！已播放云端 AI 语音', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  /* ========================================================================
     启动初始化
     ======================================================================== */
  audioEngine.onVoicesLoaded = voices => populateSystemVoiceSelect(voices);
  if (audioEngine.systemVoices.length) {
    populateSystemVoiceSelect(audioEngine.systemVoices);
  } else {
    populateSystemVoiceSelect([]);
  }

  bindEvents();
  syncFormFromState();
})(window.MCP);
