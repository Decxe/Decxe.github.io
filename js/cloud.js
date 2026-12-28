/* ==========================================================================
   絮帧 · 轻量云端客户端（直接调用 Supabase REST，无需额外 SDK，国内加载更稳）
   提供：注册 / 登录 / 刷新令牌 / 退出、项目表读写、AI Edge Function 调用
   ========================================================================== */

window.MCP = window.MCP || {};

(function (ns) {
  'use strict';

  const CFG = window.XUZHEN_CLOUD || {};
  const SESSION_KEY = 'xz_cloud_session_v1';

  const ERROR_MAP = [
    [/invalid login credentials/i, '账号或密码不正确'],
    [/user already registered|already been registered|already exists/i, '该账号已注册，请直接登录'],
    [/password should be at least/i, '密码长度请不少于 6 位'],
    [/email.*invalid|invalid.*email|unable to validate email/i, '账号格式不被接受，请换一个用户名或直接使用邮箱注册'],
    [/email not confirmed/i, '该账号尚未完成邮箱验证'],
    [/signups not allowed|signup.*disabled/i, '当前暂未开放注册'],
    [/rate limit|too many requests/i, '操作太频繁，请稍后再试'],
    [/invalid refresh token|refresh token not found|already used|session.*not found|jwt expired|token.*expired/i, '登录状态已失效，请重新登录'],
    [/failed to fetch|networkerror|load failed/i, '网络连接失败，请检查网络后重试']
  ];

  function translateError(msg) {
    const text = String(msg || '');
    for (const [re, zh] of ERROR_MAP) {
      if (re.test(text)) return zh;
    }
    return text || '请求失败，请稍后重试';
  }

  class CloudClient {
    constructor() {
      this.url = String(CFG.url || '').replace(/\/+$/, '');
      this.anonKey = String(CFG.anonKey || '');
      this.enabled = !!(this.url && this.anonKey);
      this.session = this._loadSession();
      this._refreshing = null;
      // 多标签页同步最新令牌，避免单次轮换刷新令牌互相顶掉
      window.addEventListener('storage', e => {
        if (e.key === SESSION_KEY) {
          this.session = this._loadSession();
        }
      });
    }

    /* ---------------- 会话存储 ---------------- */
    _loadSession() {
      try {
        const raw = localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY);
        return raw ? JSON.parse(raw) : null;
      } catch (e) {
        return null;
      }
    }

    _saveSession(sess, remember = true) {
      this.session = sess;
      const raw = JSON.stringify(sess);
      sessionStorage.setItem(SESSION_KEY, raw);
      if (remember) localStorage.setItem(SESSION_KEY, raw);
      else localStorage.removeItem(SESSION_KEY);
    }

    clearSession() {
      this.session = null;
      localStorage.removeItem(SESSION_KEY);
      sessionStorage.removeItem(SESSION_KEY);
    }

    _normalizeSession(data, remember) {
      if (!data || !data.access_token) return null;
      const expiresAt = data.expires_at
        ? data.expires_at * 1000
        : Date.now() + (Number(data.expires_in) || 3600) * 1000;
      const sess = {
        access_token: data.access_token,
        refresh_token: data.refresh_token,
        expires_at: expiresAt,
        user: data.user || (this.session && this.session.user) || null,
        remember: remember !== false
      };
      this._saveSession(sess, sess.remember);
      return sess;
    }

    accountToEmail(account) {
      const acc = String(account || '').trim().toLowerCase();
      if (acc.includes('@')) return acc;
      const safe = acc.replace(/[^a-z0-9._-]/g, ch => 'u' + ch.charCodeAt(0).toString(16));
      return `${safe}@${CFG.accountEmailDomain || 'users.xuzhen.app'}`;
    }

    /* ---------------- 基础请求 ---------------- */
    async _authFetch(path, body) {
      let res;
      try {
        res = await fetch(`${this.url}/auth/v1/${path}`, {
          method: 'POST',
          headers: { apikey: this.anonKey, 'Content-Type': 'application/json' },
          body: JSON.stringify(body || {})
        });
      } catch (e) {
        throw new Error(translateError(e.message));
      }
      let data = {};
      try { data = await res.json(); } catch (e) { /* ignore */ }
      if (!res.ok) {
        throw new Error(translateError(data.msg || data.message || data.error_description || data.error || `HTTP ${res.status}`));
      }
      return data;
    }

    async signUp({ account, password, nickname }, remember = true) {
      const email = this.accountToEmail(account);
      const data = await this._authFetch('signup', {
        email,
        password,
        data: { nickname, account: String(account || '').trim() }
      });
      // 已关闭邮箱验证时 signup 直接返回会话；否则返回用户对象但无会话
      if (data.access_token) return this._normalizeSession(data, remember);
      if (data.session && data.session.access_token) return this._normalizeSession(data.session, remember);
      // 兜底：尝试直接登录
      return this.signIn({ account, password }, remember);
    }

    async signIn({ account, password }, remember = true) {
      const email = this.accountToEmail(account);
      const data = await this._authFetch('token?grant_type=password', { email, password });
      return this._normalizeSession(data, remember);
    }

    async refresh() {
      // 刷新前先从存储同步最新会话，防止其他标签页已经轮换过 refresh_token
      const latest = this._loadSession();
      if (latest && latest.access_token && latest.expires_at > Date.now() + 60 * 1000) {
        this.session = latest;
        return this.session;
      }
      if (latest && latest.refresh_token) {
        this.session = latest;
      }
      if (!this.session || !this.session.refresh_token) {
        this.clearSession();
        window.dispatchEvent(new CustomEvent('xuzhen:session-expired'));
        throw new Error('登录状态已失效，请重新登录');
      }
      if (this._refreshing) return this._refreshing;
      this._refreshing = (async () => {
        try {
          const data = await this._authFetch('token?grant_type=refresh_token', {
            refresh_token: this.session.refresh_token
          });
          return this._normalizeSession(data, this.session.remember);
        } catch (err) {
          // 再次检查是否刚被另一标签页刷新成功
          const synced = this._loadSession();
          if (synced && synced.access_token && synced.expires_at > Date.now() + 30 * 1000) {
            this.session = synced;
            return this.session;
          }
          if (/失效|过期|invalid|not found|400|401/i.test(String(err && err.message))) {
            this.clearSession();
            window.dispatchEvent(new CustomEvent('xuzhen:session-expired'));
            throw new Error('登录状态已失效，请重新登录');
          }
          throw err;
        } finally {
          this._refreshing = null;
        }
      })();
      return this._refreshing;
    }

    async getValidToken() {
      const latest = this._loadSession();
      if (latest && latest.access_token) {
        if (!this.session || (latest.expires_at || 0) >= (this.session.expires_at || 0)) {
          this.session = latest;
        }
      }
      if (!this.session) {
        window.dispatchEvent(new CustomEvent('xuzhen:session-expired'));
        throw new Error('请先登录');
      }
      if (Date.now() > (this.session.expires_at || 0) - 60 * 1000) {
        await this.refresh();
      }
      return this.session.access_token;
    }

    async signOut() {
      const token = this.session && this.session.access_token;
      this.clearSession();
      if (!token) return;
      try {
        await fetch(`${this.url}/auth/v1/logout`, {
          method: 'POST',
          headers: { apikey: this.anonKey, Authorization: `Bearer ${token}` }
        });
      } catch (e) { /* ignore */ }
    }

    getUserProfile() {
      const u = this.session && this.session.user;
      if (!u) return null;
      const meta = u.user_metadata || {};
      const account = meta.account || String(u.email || '').split('@')[0];
      return {
        id: u.id,
        account,
        email: u.email,
        nickname: meta.nickname || account || '创作者',
        createdAt: u.created_at ? Date.parse(u.created_at) : Date.now()
      };
    }

    /* ---------------- 数据表（PostgREST） ---------------- */
    async rest(method, pathAndQuery, body, extraHeaders = {}, retried = false) {
      const token = await this.getValidToken();
      const res = await fetch(`${this.url}/rest/v1/${pathAndQuery}`, {
        method,
        headers: {
          apikey: this.anonKey,
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          ...extraHeaders
        },
        body: body ? JSON.stringify(body) : undefined
      });
      if (res.status === 401 && !retried) {
        await this.refresh();
        return this.rest(method, pathAndQuery, body, extraHeaders, true);
      }
      if (!res.ok) {
        let t = '';
        try { t = await res.text(); } catch (e) { /* ignore */ }
        throw new Error(`云端数据请求失败 (${res.status}) ${t.slice(0, 120)}`);
      }
      if (res.status === 204) return null;
      const txt = await res.text();
      return txt ? JSON.parse(txt) : null;
    }

    listProjects() {
      return this.rest('GET', 'projects?select=id,name,data,created_at,updated_at&order=updated_at.desc');
    }

    upsertProject(project) {
      const uid = this.session && this.session.user && this.session.user.id;
      return this.rest(
        'POST',
        'projects?on_conflict=user_id,id',
        [{
          user_id: uid,
          id: project.id,
          name: project.name || '未命名项目',
          data: project.data || {},
          updated_at: new Date(project.updatedAt || Date.now()).toISOString()
        }],
        { Prefer: 'resolution=merge-duplicates,return=minimal' }
      );
    }

    deleteProject(projectId) {
      return this.rest('DELETE', `projects?id=eq.${encodeURIComponent(projectId)}`);
    }

    /* ---------------- AI Edge Function ---------------- */
    async invokeAI(payload, retried = false) {
      if (!this.enabled) throw new Error('云端 AI 服务尚未配置');
      const token = await this.getValidToken();
      let res;
      try {
        res = await fetch(`${this.url}/functions/v1/${CFG.aiFunction || 'xuzhen-ai'}`, {
          method: 'POST',
          headers: {
            apikey: this.anonKey,
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            ...(CFG.functionRegion ? { 'x-region': CFG.functionRegion } : {})
          },
          body: JSON.stringify(payload)
        });
      } catch (e) {
        throw new Error(translateError(e.message));
      }
      if (res.status === 401 && !retried) {
        await this.refresh();
        return this.invokeAI(payload, true);
      }
      let data = {};
      try { data = await res.json(); } catch (e) { /* ignore */ }
      if (!res.ok || data.error) {
        throw new Error(data.error || `AI 服务请求失败 (HTTP ${res.status})`);
      }
      return data;
    }

    /* ---------------- 实时分析与态势大屏 Edge Function ---------------- */
    async invokeAnalytics(payload, { requireAuth = false } = {}, retried = false) {
      if (!this.enabled) throw new Error('云端分析服务尚未配置');
      const headers = {
        apikey: this.anonKey,
        'Content-Type': 'application/json',
        ...(CFG.functionRegion ? { 'x-region': CFG.functionRegion } : {})
      };
      if (requireAuth) {
        const token = await this.getValidToken();
        headers.Authorization = `Bearer ${token}`;
      } else if (this.session && this.session.access_token && Date.now() < (this.session.expires_at || 0) - 30 * 1000) {
        headers.Authorization = `Bearer ${this.session.access_token}`;
      }

      let res;
      try {
        res = await fetch(`${this.url}/functions/v1/${CFG.analyticsFunction || 'xuzhen-analytics'}`, {
          method: 'POST',
          headers,
          body: JSON.stringify(payload || {})
        });
      } catch (e) {
        throw new Error(translateError(e.message));
      }

      if (requireAuth && res.status === 401 && !retried) {
        await this.refresh();
        return this.invokeAnalytics(payload, { requireAuth }, true);
      }

      let data = {};
      try { data = await res.json(); } catch (e) { /* ignore */ }
      if (!res.ok || data.error) {
        throw new Error(data.error || `分析服务请求失败 (HTTP ${res.status})`);
      }
      return data;
    }
  }

  ns.Cloud = new CloudClient();
  ns.Cloud.translateError = translateError;
})(window.MCP);
