/* ==========================================================================
   絮帧 · 轻量级实时访客与业务遥测上报器
   自动采集：访客进入、在线心跳、离开事件、登录/注册、AI 调用、导出成片
   所有真实 IP 与地理位置由 Supabase Edge Function 服务端解析，前端绝不阻塞主业务
   ========================================================================== */

window.MCP = window.MCP || {};

(function (ns) {
  'use strict';

  const SID_KEY = 'xz_sid_v1';
  const HEARTBEAT_MS = 30 * 1000;

  function getSessionId() {
    try {
      let sid = sessionStorage.getItem(SID_KEY);
      if (!sid) {
        sid = 's_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
        sessionStorage.setItem(SID_KEY, sid);
      }
      return sid;
    } catch (e) {
      return 's_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
    }
  }

  function detectClientEnv() {
    const ua = navigator.userAgent || '';
    let deviceType = 'Desktop';
    if (/iPad|Tablet|PlayBook|Silk/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) {
      deviceType = 'Tablet';
    } else if (/Mobi|iPhone|iPod|Android|Mobile/i.test(ua)) {
      deviceType = 'Mobile';
    }

    let osName = 'Unknown';
    if (/Windows/i.test(ua)) osName = 'Windows';
    else if (/iPhone|iPad|iPod/i.test(ua)) osName = 'iOS';
    else if (/Android/i.test(ua)) osName = 'Android';
    else if (/Mac OS X|Macintosh/i.test(ua)) osName = 'macOS';
    else if (/Linux/i.test(ua)) osName = 'Linux';

    let browserName = 'Other';
    if (/MicroMessenger/i.test(ua)) browserName = 'WeChat';
    else if (/Edg\//i.test(ua)) browserName = 'Edge';
    else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) browserName = 'Chrome';
    else if (/Firefox\//i.test(ua)) browserName = 'Firefox';
    else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browserName = 'Safari';

    let referrer = '直接访问';
    try {
      if (document.referrer) {
        const refUrl = new URL(document.referrer);
        if (refUrl.origin !== location.origin) {
          referrer = refUrl.hostname;
        }
      }
    } catch (e) { /* ignore */ }

    const screenRes = (window.screen && screen.width && screen.height)
      ? `${screen.width}×${screen.height}`
      : '';

    return { deviceType, osName, browserName, referrer, screenRes };
  }

  class Telemetry {
    constructor() {
      this.sessionId = getSessionId();
      this.env = detectClientEnv();
      this.path = '/';
      this.started = false;
      this.timer = null;
    }

    _buildBasePayload(action, eventType, meta) {
      const user = ns.Cloud && typeof ns.Cloud.getUserProfile === 'function'
        ? ns.Cloud.getUserProfile()
        : null;
      return {
        action,
        sessionId: this.sessionId,
        eventType: eventType || 'visit',
        username: (user && (user.nickname || user.account)) || '游客',
        path: this.path || location.pathname || '/',
        deviceType: this.env.deviceType,
        osName: this.env.osName,
        browserName: this.env.browserName,
        referrer: this.env.referrer,
        screenRes: this.env.screenRes,
        meta: meta || {}
      };
    }

    init(pagePath) {
      if (this.started) return;
      this.started = true;
      this.path = pagePath || location.pathname || '/';

      if (!ns.Cloud || !ns.Cloud.enabled) return;

      // 首屏异步上报访问事件（不阻塞 UI 渲染）
      setTimeout(() => {
        this.track('visit', { title: document.title });
      }, 150);

      // 每 30 秒在页面可见时发送一次在线心跳
      this.timer = setInterval(() => {
        if (document.hidden) return;
        this.heartbeat();
      }, HEARTBEAT_MS);

      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) this.heartbeat();
      });

      window.addEventListener('pagehide', () => {
        this.leave();
      });
    }

    track(eventType, meta) {
      if (!ns.Cloud || !ns.Cloud.enabled) return;
      const payload = this._buildBasePayload('track', eventType, meta);
      ns.Cloud.invokeAnalytics(payload, { requireAuth: false }).catch(() => {});
    }

    heartbeat() {
      if (!ns.Cloud || !ns.Cloud.enabled) return;
      const payload = this._buildBasePayload('heartbeat', 'heartbeat');
      ns.Cloud.invokeAnalytics(payload, { requireAuth: false }).catch(() => {});
    }

    leave() {
      if (!ns.Cloud || !ns.Cloud.enabled) return;
      const cfg = window.XUZHEN_CLOUD || {};
      const url = `${ns.Cloud.url}/functions/v1/${cfg.analyticsFunction || 'xuzhen-analytics'}`;
      try {
        fetch(url, {
          method: 'POST',
          keepalive: true,
          headers: {
            apikey: ns.Cloud.anonKey,
            'Content-Type': 'application/json',
            ...(cfg.functionRegion ? { 'x-region': cfg.functionRegion } : {})
          },
          body: JSON.stringify({ action: 'leave', sessionId: this.sessionId })
        }).catch(() => {});
      } catch (e) { /* ignore */ }
    }
  }

  ns.Telemetry = new Telemetry();
})(window.MCP);
