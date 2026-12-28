/* ==========================================================================
   絮帧 · 账号认证与多项目存储模块
   云端模式（已配置 Supabase）：账号与项目跨设备互通，任意设备登录即可继续创作
   本机模式（未配置云端时自动降级）：SHA-256 加盐哈希保存在当前浏览器
   对外接口保持同步读取（基于本地缓存），写入时后台自动同步到云端
   ========================================================================== */

window.MCP = window.MCP || {};

(function (ns) {
  'use strict';

  const USERS_KEY = 'mcp_accounts_v1';
  const SESSION_KEY = 'mcp_session_v1';

  async function hashPassword(password, salt) {
    const raw = `${salt}::${password}::mcp2026`;
    if (window.crypto && window.crypto.subtle) {
      const bytes = new TextEncoder().encode(raw);
      const digest = await window.crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(digest))
        .map(b => b.toString(16).padStart(2, '0'))
        .join('');
    }
    let h = 2166136261;
    for (let i = 0; i < raw.length; i++) {
      h ^= raw.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return 'fb_' + (h >>> 0).toString(16);
  }

  function loadUsers() {
    try {
      const raw = localStorage.getItem(USERS_KEY);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list : [];
    } catch (e) {
      return [];
    }
  }

  function saveUsers(list) {
    localStorage.setItem(USERS_KEY, JSON.stringify(list));
  }

  function normalizeAccount(val) {
    return String(val || '').trim().toLowerCase();
  }

  function validateRegister({ account, password, confirmPassword }) {
    const acc = normalizeAccount(account);
    if (!acc || acc.length < 3) throw new Error('请输入至少 3 位用户名或邮箱');
    if (!acc.includes('@') && !/^[a-z0-9_.\-\u4e00-\u9fa5]+$/i.test(acc)) {
      throw new Error('用户名仅支持中英文、数字、下划线、点和短横线');
    }
    if (!password || password.length < 6) throw new Error('密码长度请不少于 6 位');
    if (password !== confirmPassword) throw new Error('两次输入的密码不一致，请核对');
    return acc;
  }

  class AuthManager {
    constructor() {
      this.cloud = ns.Cloud && ns.Cloud.enabled ? ns.Cloud : null;
      this.isCloud = !!this.cloud;
      this.currentUser = this.isCloud ? this.cloud.getUserProfile() : this._restoreLocalSession();
      this._pendingUploads = new Map();
      this._uploadTimer = null;
      window.addEventListener('online', () => this._flushUploads());
    }

    /* ======================================================================
       本机模式会话
       ====================================================================== */
    _restoreLocalSession() {
      try {
        const raw = localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY);
        if (!raw) return null;
        const sess = JSON.parse(raw);
        if (!sess || !sess.id) return null;
        const found = loadUsers().find(u => u.id === sess.id);
        return found ? { id: found.id, account: found.account, nickname: found.nickname, createdAt: found.createdAt } : null;
      } catch (e) {
        return null;
      }
    }

    _persistLocalSession(user, remember) {
      const payload = JSON.stringify({ id: user.id, ts: Date.now() });
      sessionStorage.setItem(SESSION_KEY, payload);
      if (remember) localStorage.setItem(SESSION_KEY, payload);
      else localStorage.removeItem(SESSION_KEY);
      this.currentUser = { id: user.id, account: user.account, nickname: user.nickname, createdAt: user.createdAt };
    }

    getUser() {
      return this.currentUser;
    }

    getUserCount() {
      return this.isCloud ? 1 : loadUsers().length;
    }

    /** 启动时恢复登录态：云端模式下静默刷新令牌 */
    async restore() {
      if (!this.isCloud) return this.currentUser;
      if (!this.cloud.session) return null;
      try {
        await this.cloud.getValidToken();
        this.currentUser = this.cloud.getUserProfile();
        return this.currentUser;
      } catch (e) {
        // 网络不可用时仍允许使用本地缓存继续创作，令牌失效或过期则清理并要求重登
        if (/失效|过期|请先登录|refresh token|not found/i.test(String(e && e.message))) {
          this.cloud.clearSession();
          this.currentUser = null;
          return null;
        }
        return this.currentUser;
      }
    }

    isSignupAllowed() {
      const cfg = window.XUZHEN_CLOUD || {};
      return cfg.allowSignup !== false;
    }

    async register({ account, nickname, password, confirmPassword }) {
      if (!this.isSignupAllowed()) {
        throw new Error('当前暂未开放新用户注册，请使用已有账号登录');
      }
      const acc = validateRegister({ account, password, confirmPassword });
      const nick = (String(nickname || '').trim() || acc.split('@')[0] || '创作者').slice(0, 16);

      if (this.isCloud) {
        await this.cloud.signUp({ account: acc, password, nickname: nick }, true);
        this.currentUser = this.cloud.getUserProfile();
        await this.syncFromCloud();
        return this.currentUser;
      }

      const users = loadUsers();
      if (users.some(u => u.account === acc)) throw new Error('该账号已注册，请直接返回登录');
      const salt = Math.random().toString(36).slice(2, 12);
      const user = {
        id: 'u_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        account: acc,
        nickname: nick,
        salt,
        passwordHash: await hashPassword(password, salt),
        createdAt: Date.now()
      };
      users.push(user);
      saveUsers(users);
      this._persistLocalSession(user, true);
      return this.currentUser;
    }

    async login({ account, password, remember = true }) {
      const acc = normalizeAccount(account);
      if (!acc) throw new Error('请输入用户名或邮箱');
      if (!password) throw new Error('请输入登录密码');

      if (this.isCloud) {
        await this.cloud.signIn({ account: acc, password }, remember);
        this.currentUser = this.cloud.getUserProfile();
        await this.syncFromCloud();
        return this.currentUser;
      }

      const user = loadUsers().find(u => u.account === acc);
      if (!user) throw new Error('账号不存在，请先点击下方「立即注册」创建账号');
      const hash = await hashPassword(password, user.salt);
      if (hash !== user.passwordHash) throw new Error('密码不正确，请重新输入');
      this._persistLocalSession(user, remember);
      return this.currentUser;
    }

    logout() {
      this._flushUploads();
      this.currentUser = null;
      if (this.isCloud) {
        this.cloud.signOut();
      }
      localStorage.removeItem(SESSION_KEY);
      sessionStorage.removeItem(SESSION_KEY);
    }

    /* ======================================================================
       项目草稿箱：本地缓存 + 云端同步
       ====================================================================== */
    _projectsKey() {
      const uid = (this.currentUser && this.currentUser.id) || 'guest';
      return `mcp_projects_${uid}_v1`;
    }

    _activeProjectKey() {
      const uid = (this.currentUser && this.currentUser.id) || 'guest';
      return `mcp_active_proj_${uid}_v1`;
    }

    _writeCache(list) {
      try {
        localStorage.setItem(this._projectsKey(), JSON.stringify(list.slice(0, 30)));
      } catch (e) { /* ignore quota */ }
    }

    setActiveProjectId(projectId) {
      if (!projectId) return;
      try { localStorage.setItem(this._activeProjectKey(), projectId); } catch (e) { /* ignore */ }
    }

    getActiveProjectId() {
      try { return localStorage.getItem(this._activeProjectKey()) || ''; } catch (e) { return ''; }
    }

    listProjects() {
      try {
        const raw = localStorage.getItem(this._projectsKey());
        const arr = raw ? JSON.parse(raw) : [];
        return Array.isArray(arr) ? arr.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)) : [];
      } catch (e) {
        return [];
      }
    }

    /** 从云端拉取项目并与本地缓存合并（以更新时间较新的为准） */
    async syncFromCloud() {
      if (!this.isCloud || !this.currentUser) return this.listProjects();
      try {
        const rows = (await this.cloud.listProjects()) || [];
        const local = this.listProjects();
        const map = new Map();
        rows.forEach(r => {
          map.set(r.id, {
            id: r.id,
            name: r.name,
            data: r.data || {},
            createdAt: Date.parse(r.created_at) || Date.now(),
            updatedAt: Date.parse(r.updated_at) || Date.now()
          });
        });
        local.forEach(p => {
          const remote = map.get(p.id);
          if (!remote || (p.updatedAt || 0) > (remote.updatedAt || 0) + 1000) {
            map.set(p.id, p);
            this._pendingUploads.set(p.id, p);
          }
        });
        const merged = Array.from(map.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        this._writeCache(merged);
        this._scheduleUpload();
        return merged;
      } catch (e) {
        console.warn('[絮帧] 云端项目同步失败，暂用本地缓存：', e);
        return this.listProjects();
      }
    }

    saveProject(project) {
      const list = this.listProjects();
      const now = Date.now();
      const idx = list.findIndex(p => p.id === project.id);
      const record = { ...project, updatedAt: now, createdAt: project.createdAt || now };
      if (idx >= 0) list[idx] = record;
      else list.unshift(record);
      this._writeCache(list);
      if (this.isCloud) {
        this._pendingUploads.set(record.id, record);
        this._scheduleUpload();
      }
      return record;
    }

    deleteProject(projectId) {
      const list = this.listProjects().filter(p => p.id !== projectId);
      this._writeCache(list);
      this._pendingUploads.delete(projectId);
      if (this.isCloud) {
        this.cloud.deleteProject(projectId).catch(e => console.warn('[絮帧] 云端删除失败：', e));
      }
      return list;
    }

    _scheduleUpload() {
      clearTimeout(this._uploadTimer);
      this._uploadTimer = setTimeout(() => this._flushUploads(), 900);
    }

    async _flushUploads() {
      if (!this.isCloud || !this.cloud.session || !this._pendingUploads.size) return;
      const items = Array.from(this._pendingUploads.values());
      for (const item of items) {
        try {
          await this.cloud.upsertProject(item);
          if (this._pendingUploads.get(item.id) === item) this._pendingUploads.delete(item.id);
        } catch (e) {
          console.warn('[絮帧] 项目云同步失败，稍后重试：', e);
          clearTimeout(this._uploadTimer);
          this._uploadTimer = setTimeout(() => this._flushUploads(), 15000);
          return;
        }
      }
    }
  }

  ns.AuthManager = AuthManager;
})(window.MCP);
