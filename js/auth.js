/* ==========================================================================
   秒成片 · 账号认证与多项目存储模块
   支持：本地安全注册/登录（SHA-256 哈希）、会话保持、按账号隔离的项目草稿箱
   ========================================================================== */

window.MCP = window.MCP || {};

(function (ns) {
  'use strict';

  const USERS_KEY = 'mcp_accounts_v1';
  const SESSION_KEY = 'mcp_session_v1';

  /** 使用 Web Crypto SHA-256 对密码加盐哈希（兼容无 subtle 时的降级哈希） */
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

  class AuthManager {
    constructor() {
      this.currentUser = this._restoreSession();
    }

    _restoreSession() {
      try {
        const raw = localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY);
        if (!raw) return null;
        const sess = JSON.parse(raw);
        if (!sess || !sess.id) return null;
        const users = loadUsers();
        const found = users.find(u => u.id === sess.id);
        return found ? { id: found.id, account: found.account, nickname: found.nickname, createdAt: found.createdAt } : null;
      } catch (e) {
        return null;
      }
    }

    _persistSession(user, remember) {
      const payload = JSON.stringify({ id: user.id, ts: Date.now() });
      sessionStorage.setItem(SESSION_KEY, payload);
      if (remember) {
        localStorage.setItem(SESSION_KEY, payload);
      } else {
        localStorage.removeItem(SESSION_KEY);
      }
      this.currentUser = {
        id: user.id,
        account: user.account,
        nickname: user.nickname,
        createdAt: user.createdAt
      };
    }

    getUser() {
      return this.currentUser;
    }

    getUserCount() {
      return loadUsers().length;
    }

    async register({ account, nickname, password, confirmPassword }) {
      const acc = normalizeAccount(account);
      const nick = String(nickname || '').trim() || acc.split('@')[0] || '创作者';

      if (!acc || acc.length < 3) {
        throw new Error('请输入至少 3 位账号、邮箱或手机号');
      }
      if (!password || password.length < 6) {
        throw new Error('密码长度请不少于 6 位');
      }
      if (password !== confirmPassword) {
        throw new Error('两次输入的密码不一致，请核对');
      }

      const users = loadUsers();
      if (users.some(u => u.account === acc)) {
        throw new Error('该账号已注册，请直接返回登录');
      }

      const salt = Math.random().toString(36).slice(2, 12);
      const passwordHash = await hashPassword(password, salt);
      const user = {
        id: 'u_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        account: acc,
        nickname: nick.slice(0, 16),
        salt,
        passwordHash,
        createdAt: Date.now()
      };
      users.push(user);
      saveUsers(users);
      this._persistSession(user, true);
      return this.currentUser;
    }

    async login({ account, password, remember = true }) {
      const acc = normalizeAccount(account);
      if (!acc) throw new Error('请输入账号、邮箱或手机号');
      if (!password) throw new Error('请输入登录密码');

      const users = loadUsers();
      const user = users.find(u => u.account === acc);
      if (!user) {
        throw new Error('账号不存在，请先点击下方「立即注册」创建账号');
      }

      const hash = await hashPassword(password, user.salt);
      if (hash !== user.passwordHash) {
        throw new Error('密码不正确，请重新输入');
      }

      this._persistSession(user, remember);
      return this.currentUser;
    }

    logout() {
      this.currentUser = null;
      localStorage.removeItem(SESSION_KEY);
      sessionStorage.removeItem(SESSION_KEY);
    }

    /* ======================================================================
       按账号隔离的多项目草稿箱（Project Store）
       ====================================================================== */
    _projectsKey() {
      const uid = (this.currentUser && this.currentUser.id) || 'guest';
      return `mcp_projects_${uid}_v1`;
    }

    _activeProjectKey() {
      const uid = (this.currentUser && this.currentUser.id) || 'guest';
      return `mcp_active_proj_${uid}_v1`;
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

    saveProject(project) {
      const list = this.listProjects();
      const now = Date.now();
      const idx = list.findIndex(p => p.id === project.id);
      const record = {
        ...project,
        updatedAt: now,
        createdAt: project.createdAt || now
      };
      if (idx >= 0) {
        list[idx] = record;
      } else {
        list.unshift(record);
      }
      // 最多保留 20 个项目避免占满 localStorage
      const trimmed = list.slice(0, 20);
      try {
        localStorage.setItem(this._projectsKey(), JSON.stringify(trimmed));
      } catch (e) { /* ignore quota */ }
      return record;
    }

    deleteProject(projectId) {
      const list = this.listProjects().filter(p => p.id !== projectId);
      localStorage.setItem(this._projectsKey(), JSON.stringify(list));
      return list;
    }
  }

  ns.AuthManager = AuthManager;
})(window.MCP);
