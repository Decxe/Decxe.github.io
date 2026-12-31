/* ==========================================================================
   絮帧 · 2027 元旦轻奢季节性点缀引擎 (Champagne Gold · Vermilion · Winter Snow)
   特点：
     - 极其克制的浅色高级感：微距细雪 + 香槟金四角星芒 + 零星朱金金箔
     - 点击「2027 · 岁启新帧」/「2027」/「迎新」可绽放优雅的新年星光烟花
     - 支持一键开关飘落效果，标签页切后台自动暂停省电，尊重 reduced-motion
   ========================================================================== */

window.MCP = window.MCP || {};

(function (ns) {
  'use strict';

  const STORAGE_KEY = 'xz_festive_off_v1';

  class Festive2027 {
    constructor() {
      this.canvas = document.getElementById('festive-canvas');
      if (!this.canvas) return;
      this.ctx = this.canvas.getContext('2d');

      this.toggleBtn = document.getElementById('btn-festive-toggle');
      this.authBadge = document.getElementById('btn-auth-festive');
      this.brandSeal = document.getElementById('btn-brand-ny');

      this.reducedMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      this.ambientOn = !this.reducedMotion && sessionStorage.getItem(STORAGE_KEY) !== '1';

      this.ambient = [];
      this.bursts = [];
      this.rafId = null;
      this.lastTs = 0;
      this.w = window.innerWidth || 1280;
      this.h = window.innerHeight || 800;

      this._resize();
      this._seedAmbient();
      this._bindUI();
      this._syncToggleUI();

      if (this.ambientOn) this._start();
    }

    _resize() {
      const w = Math.max(200, window.innerWidth || 1280);
      const h = Math.max(200, window.innerHeight || 800);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      this.w = w;
      this.h = h;
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    _makeAmbientParticle(fromTop = false) {
      const roll = Math.random();
      const kind = roll < 0.56 ? 'snow' : (roll < 0.84 ? 'spark' : 'foil');
      return {
        kind,
        x: Math.random() * this.w,
        y: fromTop ? -14 - Math.random() * 40 : Math.random() * this.h,
        r: kind === 'snow' ? 1.8 + Math.random() * 2.8 : (kind === 'spark' ? 2.6 + Math.random() * 3.4 : 2.2 + Math.random() * 2.4),
        vx: -8 + Math.random() * 16,
        vy: 14 + Math.random() * 24,
        swayAmp: 8 + Math.random() * 16,
        swayFreq: 0.6 + Math.random() * 0.9,
        phase: Math.random() * Math.PI * 2,
        rot: Math.random() * Math.PI * 2,
        rotSpeed: (Math.random() - 0.5) * 1.4,
        alpha: kind === 'snow' ? 0.34 + Math.random() * 0.32 : (kind === 'spark' ? 0.32 + Math.random() * 0.34 : 0.28 + Math.random() * 0.28),
        vermilion: kind === 'foil' && Math.random() < 0.42
      };
    }

    _seedAmbient() {
      const target = this.w < 820 ? 12 : 24;
      this.ambient = [];
      for (let i = 0; i < target; i++) {
        this.ambient.push(this._makeAmbientParticle(false));
      }
    }

    _bindUI() {
      window.addEventListener('resize', () => {
        this._resize();
        const target = this.w < 820 ? 12 : 24;
        while (this.ambient.length < target) this.ambient.push(this._makeAmbientParticle(false));
        if (this.ambient.length > target) this.ambient.length = target;
      });

      document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
          this._stop();
        } else if (this.ambientOn || this.bursts.length) {
          this.lastTs = 0;
          this._start();
        }
      });

      const celebrate = (el, withToast = true) => {
        if (el) {
          const rect = el.getBoundingClientRect();
          this.burst(rect.left + rect.width / 2, rect.top + rect.height / 2);
        } else {
          this.burst(this.w * 0.5, this.h * 0.25);
        }
        if (withToast) this._showGreeting();
      };

      if (this.authBadge) {
        this.authBadge.addEventListener('click', () => celebrate(this.authBadge, true));
      }
      if (this.brandSeal) {
        this.brandSeal.addEventListener('click', () => celebrate(this.brandSeal, true));
      }
      if (this.toggleBtn) {
        this.toggleBtn.addEventListener('click', () => {
          this.toggleAmbient();
          if (this.ambientOn) celebrate(this.toggleBtn, true);
        });
      }
    }

    _showGreeting() {
      const box = document.getElementById('toast-container');
      if (!box) return;
      // 避免连续点击刷屏
      const existing = box.querySelector('.toast-ny');
      if (existing) existing.remove();
      const el = document.createElement('div');
      el.className = 'toast toast-ny';
      el.textContent = '2027 元旦快乐 · 愿新岁帧帧精彩';
      box.appendChild(el);
      setTimeout(() => {
        el.style.opacity = '0';
        el.style.transform = 'translateY(-6px)';
        el.style.transition = 'all 0.22s ease';
        setTimeout(() => el.remove(), 240);
      }, 2800);
    }

    _syncToggleUI() {
      if (!this.toggleBtn) return;
      this.toggleBtn.classList.toggle('is-off', !this.ambientOn);
      this.toggleBtn.setAttribute('aria-pressed', this.ambientOn ? 'true' : 'false');
      this.toggleBtn.title = this.ambientOn ? '已开启 2027 新年飘落点缀（点击关闭）' : '已关闭新年飘落点缀（点击开启）';
    }

    toggleAmbient() {
      this.ambientOn = !this.ambientOn;
      sessionStorage.setItem(STORAGE_KEY, this.ambientOn ? '0' : '1');
      this._syncToggleUI();
      if (this.ambientOn) {
        this.lastTs = 0;
        this._start();
      } else if (!this.bursts.length) {
        this._stop();
        this.ctx.clearRect(0, 0, this.w, this.h);
      }
    }

    burst(x, y) {
      const palette = ['#d4a84f', '#e7c980', '#c94a3a', '#f2e0b6', '#b88b35'];
      const count = 32;
      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.28;
        const speed = 65 + Math.random() * 145;
        this.bursts.push({
          x,
          y,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 28,
          r: 2.2 + Math.random() * 3.6,
          star: i % 2 === 0,
          color: palette[i % palette.length],
          life: 0,
          maxLife: 0.95 + Math.random() * 0.55,
          rot: Math.random() * Math.PI
        });
      }
      this.lastTs = 0;
      this._start();
    }

    _drawFourPointStar(ctx, x, y, r, rot, fill, alpha) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rot);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = fill;
      ctx.beginPath();
      const inner = r * 0.30;
      for (let i = 0; i < 8; i++) {
        const rad = i % 2 === 0 ? r : inner;
        const a = (i * Math.PI) / 4;
        const px = Math.cos(a) * rad;
        const py = Math.sin(a) * rad;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    _start() {
      if (this.rafId !== null || document.hidden) return;
      const tick = ts => {
        if (!this.lastTs) this.lastTs = ts;
        const dt = Math.min(0.05, Math.max(0.001, (ts - this.lastTs) / 1000));
        this.lastTs = ts;

        const ctx = this.ctx;
        ctx.clearRect(0, 0, this.w, this.h);

        // 1. 飘落微雪 / 香槟金星芒 / 朱金金箔
        if (this.ambientOn) {
          const sec = ts * 0.001;
          for (let i = 0; i < this.ambient.length; i++) {
            const p = this.ambient[i];
            p.y += p.vy * dt;
            p.x += (p.vx + Math.sin(sec * p.swayFreq + p.phase) * p.swayAmp) * dt;
            p.rot += p.rotSpeed * dt;

            if (p.y > this.h + 18 || p.x < -24 || p.x > this.w + 24) {
              this.ambient[i] = this._makeAmbientParticle(true);
              continue;
            }

            if (p.kind === 'snow') {
              ctx.save();
              ctx.globalAlpha = p.alpha;
              ctx.fillStyle = '#ffffff';
              ctx.shadowColor = 'rgba(148, 163, 184, 0.35)';
              ctx.shadowBlur = 4;
              ctx.beginPath();
              ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
              ctx.fill();
              ctx.restore();
            } else if (p.kind === 'spark') {
              const twinkle = 0.55 + 0.45 * Math.sin(sec * 2.4 + p.phase);
              this._drawFourPointStar(ctx, p.x, p.y, p.r * twinkle, p.rot, '#cfa34b', p.alpha * twinkle);
            } else {
              ctx.save();
              ctx.translate(p.x, p.y);
              ctx.rotate(p.rot);
              ctx.globalAlpha = p.alpha;
              ctx.fillStyle = p.vermilion ? '#c94a3a' : '#dec078';
              ctx.fillRect(-p.r, -p.r * 0.46, p.r * 2, p.r * 0.92);
              ctx.restore();
            }
          }
        }

        // 2. 点击绽放的新年星光粒子
        for (let i = this.bursts.length - 1; i >= 0; i--) {
          const b = this.bursts[i];
          b.life += dt;
          if (b.life >= b.maxLife) {
            this.bursts.splice(i, 1);
            continue;
          }
          const drag = Math.pow(0.24, dt);
          b.vx *= drag;
          b.vy = b.vy * drag + 96 * dt;
          b.x += b.vx * dt;
          b.y += b.vy * dt;
          b.rot += 2.2 * dt;

          const p = 1 - b.life / b.maxLife;
          const alpha = Math.pow(p, 1.35);
          if (b.star) {
            this._drawFourPointStar(ctx, b.x, b.y, b.r * (0.65 + 0.55 * p), b.rot, b.color, alpha);
          } else {
            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.fillStyle = b.color;
            ctx.beginPath();
            ctx.arc(b.x, b.y, b.r * 0.65, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }
        }

        if (this.ambientOn || this.bursts.length) {
          this.rafId = requestAnimationFrame(tick);
        } else {
          this._stop();
        }
      };
      this.rafId = requestAnimationFrame(tick);
    }

    _stop() {
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    ns.Festive2027 = new Festive2027();
  });
})(window.MCP);
