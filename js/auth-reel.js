/* ==========================================================================
   絮帧 · 登录页左半屏轻奢动态影展背景引擎 (60fps Canvas Showreel)
   特点：
     - 4 组高定浅色光影关键帧 + 平滑交叉溶解 + 定制 Ken Burns 运镜
     - 实时程序化叠加：晨光焦散光带 + 浮游光尘 + 极细松石青声波丝带（首帧即有动态）
     - 兼容 100% 浏览器（含 iOS Safari 低电量模式与微信内置浏览器）
     - 登录隐藏 / 标签页切后台自动暂停渲染，零多余耗电
   ========================================================================== */

window.MCP = window.MCP || {};

(function (ns) {
  'use strict';

  const SCENES = [
    {
      src: 'assets/auth-reel-1.jpg?v=20261228j',
      title: '晨光棱镜',
      zoomFrom: 1.04, zoomTo: 1.13,
      panXFrom: -0.028, panXTo: 0.024,
      panYFrom: 0.015, panYTo: -0.018
    },
    {
      src: 'assets/auth-reel-2.jpg?v=20261228j',
      title: '轻风素帷',
      zoomFrom: 1.12, zoomTo: 1.04,
      panXFrom: 0.024, panXTo: -0.022,
      panYFrom: -0.012, panYTo: 0.018
    },
    {
      src: 'assets/auth-reel-3.jpg?v=20261228j',
      title: '光影流帧',
      zoomFrom: 1.13, zoomTo: 1.05,
      panXFrom: 0.026, panXTo: -0.020,
      panYFrom: 0.016, panYTo: -0.016
    }
  ];

  const SCENE_DURATION = 8000;
  const TRANSITION_DURATION = 1600;
  const TOTAL_LOOP_MS = SCENE_DURATION * SCENES.length;

  function easeInOutSine(t) {
    return -(Math.cos(Math.PI * t) - 1) / 2;
  }

  function pad2(n) {
    return String(n).padStart(2, '0');
  }

  function createMotes(count) {
    const motes = [];
    for (let i = 0; i < count; i++) {
      motes.push({
        x: Math.random(),
        y: Math.random(),
        r: 2.5 + Math.random() * 8.5,
        speedY: 0.004 + Math.random() * 0.010,
        speedX: (Math.random() - 0.42) * 0.004,
        phase: Math.random() * Math.PI * 2,
        alpha: 0.14 + Math.random() * 0.24,
        teal: i % 3 === 0
      });
    }
    return motes;
  }

  class AuthReel {
    constructor() {
      this.authScreen = document.getElementById('auth-screen');
      this.canvas = document.getElementById('auth-video-canvas');
      if (!this.authScreen || !this.canvas) return;

      this.ctx = this.canvas.getContext('2d');
      this.captionEl = document.getElementById('auth-reel-caption');
      this.progressEl = document.getElementById('auth-reel-progress-bar');
      this.toggleBtn = document.getElementById('btn-auth-reel-toggle');
      this.nextBtn = document.getElementById('btn-auth-reel-next');
      this.barEl = this.canvas.parentElement ? this.canvas.parentElement.querySelector('.auth-reel-bar') : null;

      this.images = SCENES.map(() => null);
      this.loaded = SCENES.map(() => false);
      this.motes = createMotes(14);

      this.sceneIdx = 0;
      this.sceneElapsed = 0;
      this.fadeFromIdx = -1;
      this.fadeProgress = 1;
      this.timeMs = 0;
      this.lastFrameTs = 0;

      this.userPaused = false;
      this.rafId = null;
      this.width = 640;
      this.height = 800;
      this.lastCaptionKey = '';

      this._preload();
      this._bindUI();
      this._resize();
      this._observeVisibility();
      this._updateCaption();
      this._startLoop();
    }

    _preload() {
      SCENES.forEach((scene, i) => {
        const img = new Image();
        img.decoding = 'async';
        img.onload = () => {
          this.images[i] = img;
          this.loaded[i] = true;
          if (!this._isRunning()) this._renderFrame(this.timeMs);
        };
        img.src = scene.src;
      });
    }

    _bindUI() {
      if (this.toggleBtn) {
        this.toggleBtn.addEventListener('click', () => {
          this.userPaused = !this.userPaused;
          this._syncToggleIcon();
          if (this.barEl) this.barEl.classList.toggle('is-paused', this.userPaused);
          if (this.userPaused) {
            this._stopLoop();
          } else {
            this.lastFrameTs = 0;
            this._startLoop();
          }
        });
      }

      if (this.nextBtn) {
        this.nextBtn.addEventListener('click', () => {
          this.nextScene();
        });
      }

      window.addEventListener('resize', () => this._resize());
      if (typeof ResizeObserver !== 'undefined' && this.canvas.parentElement) {
        this._ro = new ResizeObserver(() => this._resize());
        this._ro.observe(this.canvas.parentElement);
      }

      this._syncToggleIcon();
    }

    _observeVisibility() {
      const check = () => {
        const hidden = this.authScreen.classList.contains('hidden') || document.hidden;
        if (hidden) {
          this._stopLoop();
        } else if (!this.userPaused) {
          this.lastFrameTs = 0;
          this._startLoop();
        }
      };

      document.addEventListener('visibilitychange', check);
      if (typeof MutationObserver !== 'undefined') {
        this._mo = new MutationObserver(check);
        this._mo.observe(this.authScreen, { attributes: true, attributeFilter: ['class'] });
      }
    }

    _syncToggleIcon() {
      if (!this.toggleBtn) return;
      if (this.userPaused) {
        this.toggleBtn.title = '播放背景影片';
        this.toggleBtn.setAttribute('aria-label', '播放背景影片');
        this.toggleBtn.innerHTML =
          '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5L8 5.5z"/></svg>';
      } else {
        this.toggleBtn.title = '暂停背景影片';
        this.toggleBtn.setAttribute('aria-label', '暂停背景影片');
        this.toggleBtn.innerHTML =
          '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6.5" y="5" width="4" height="14" rx="1"/><rect x="13.5" y="5" width="4" height="14" rx="1"/></svg>';
      }
    }

    nextScene() {
      this.fadeFromIdx = this.sceneIdx;
      this.sceneIdx = (this.sceneIdx + 1) % SCENES.length;
      this.sceneElapsed = 0;
      this.fadeProgress = 0;
      this._updateCaption();
      if (this.userPaused) {
        // 即使暂停中手动切换，也平滑过渡展示目标画面
        this.fadeProgress = 1;
        this.fadeFromIdx = -1;
        this._renderFrame(this.timeMs);
        this._updateProgress();
      }
    }

    _resize() {
      const parent = this.canvas.parentElement;
      if (!parent) return;
      const rect = parent.getBoundingClientRect();
      const w = Math.max(200, Math.round(rect.width));
      const h = Math.max(200, Math.round(rect.height));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
        this.canvas.width = Math.round(w * dpr);
        this.canvas.height = Math.round(h * dpr);
      }
      this.width = w;
      this.height = h;
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this._renderFrame(this.timeMs);
    }

    _isRunning() {
      return this.rafId !== null;
    }

    _startLoop() {
      if (this.rafId !== null) return;
      if (this.authScreen.classList.contains('hidden') || document.hidden) return;
      const tick = ts => {
        if (!this.lastFrameTs) this.lastFrameTs = ts;
        const dt = Math.min(80, Math.max(0, ts - this.lastFrameTs));
        this.lastFrameTs = ts;

        this.timeMs += dt;
        this.sceneElapsed += dt;

        if (this.fadeProgress < 1) {
          this.fadeProgress = Math.min(1, this.fadeProgress + dt / TRANSITION_DURATION);
          if (this.fadeProgress >= 1) this.fadeFromIdx = -1;
        }

        if (this.sceneElapsed >= SCENE_DURATION) {
          this.fadeFromIdx = this.sceneIdx;
          this.sceneIdx = (this.sceneIdx + 1) % SCENES.length;
          this.sceneElapsed = 0;
          this.fadeProgress = 0;
          this._updateCaption();
        }

        this._renderFrame(this.timeMs);
        this._updateProgress();
        this.rafId = requestAnimationFrame(tick);
      };
      this.rafId = requestAnimationFrame(tick);
    }

    _stopLoop() {
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    }

    _updateCaption() {
      if (!this.captionEl) return;
      const key = `${this.sceneIdx}`;
      if (key === this.lastCaptionKey) return;
      this.lastCaptionKey = key;
      const s = SCENES[this.sceneIdx];
      this.captionEl.textContent = `${pad2(this.sceneIdx + 1)} / ${pad2(SCENES.length)} · ${s.title}`;
    }

    _updateProgress() {
      if (!this.progressEl) return;
      const loopPos = this.sceneIdx * SCENE_DURATION + Math.min(this.sceneElapsed, SCENE_DURATION);
      const pct = Math.max(0, Math.min(100, (loopPos / TOTAL_LOOP_MS) * 100));
      this.progressEl.style.width = `${pct.toFixed(2)}%`;
    }

    _drawCoverScene(idx, alpha, progressT) {
      if (alpha <= 0.002) return;
      const img = this.images[idx];
      if (!img || !this.loaded[idx] || !img.naturalWidth) return;

      const s = SCENES[idx];
      const e = easeInOutSine(Math.max(0, Math.min(1, progressT)));
      const zoom = s.zoomFrom + (s.zoomTo - s.zoomFrom) * e;
      const panX = s.panXFrom + (s.panXTo - s.panXFrom) * e;
      const panY = s.panYFrom + (s.panYTo - s.panYFrom) * e;

      const w = this.width;
      const h = this.height;
      const iw = img.naturalWidth;
      const ih = img.naturalHeight;

      const baseScale = Math.max(w / iw, h / ih);
      const drawW = iw * baseScale * zoom;
      const drawH = ih * baseScale * zoom;
      const cx = (w - drawW) / 2 + panX * w;
      const cy = (h - drawH) / 2 + panY * h;

      const ctx = this.ctx;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.drawImage(img, cx, cy, drawW, drawH);
      ctx.restore();
    }

    _drawFallbackBackdrop(t) {
      const ctx = this.ctx;
      const w = this.width;
      const h = this.height;
      const grad = ctx.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, '#f3f6f8');
      grad.addColorStop(0.5, '#f9fafb');
      grad.addColorStop(1, '#eaf2f2');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, w, h);

      // 首帧未加载完时也有柔和流动日光
      const x1 = w * (0.28 + 0.12 * Math.sin(t * 0.00035));
      const y1 = h * (0.34 + 0.08 * Math.cos(t * 0.00028));
      const rg = ctx.createRadialGradient(x1, y1, 10, x1, y1, Math.max(w, h) * 0.55);
      rg.addColorStop(0, 'rgba(20, 184, 166, 0.11)');
      rg.addColorStop(1, 'rgba(255, 255, 255, 0)');
      ctx.fillStyle = rg;
      ctx.fillRect(0, 0, w, h);
    }

    _drawCausticBeams(t) {
      const ctx = this.ctx;
      const w = this.width;
      const h = this.height;
      const s = t * 0.00028;

      ctx.save();
      ctx.globalCompositeOperation = 'screen';

      for (let i = 0; i < 2; i++) {
        const bx = w * (0.22 + i * 0.56 + Math.sin(s + i * 2.1) * 0.14);
        const bw = w * (0.24 + i * 0.08);
        const beamGrad = ctx.createLinearGradient(bx - bw * 0.5, 0, bx + bw * 0.5, h);
        beamGrad.addColorStop(0, 'rgba(255, 255, 255, 0)');
        beamGrad.addColorStop(0.45, i === 0 ? 'rgba(214, 245, 241, 0.24)' : 'rgba(255, 251, 240, 0.20)');
        beamGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');

        ctx.beginPath();
        ctx.moveTo(bx - bw * 0.7, -40);
        ctx.lineTo(bx + bw * 0.25, -40);
        ctx.lineTo(bx + bw * 0.85, h + 40);
        ctx.lineTo(bx - bw * 0.15, h + 40);
        ctx.closePath();
        ctx.fillStyle = beamGrad;
        ctx.fill();
      }
      ctx.restore();
    }

    _drawBokehMotes(t) {
      const ctx = this.ctx;
      const w = this.width;
      const h = this.height;
      const sec = t * 0.001;

      ctx.save();
      for (const m of this.motes) {
        const px = ((m.x + m.speedX * sec + Math.sin(sec * 0.45 + m.phase) * 0.015) % 1 + 1) % 1;
        const py = ((m.y - m.speedY * sec) % 1 + 1) % 1;
        const pulse = 0.7 + 0.3 * Math.sin(sec * 1.1 + m.phase);
        const x = px * w;
        const y = py * h;
        const r = m.r * (0.85 + 0.25 * pulse);

        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        if (m.teal) {
          g.addColorStop(0, `rgba(20, 184, 166, ${(m.alpha * 0.55 * pulse).toFixed(3)})`);
          g.addColorStop(1, 'rgba(20, 184, 166, 0)');
        } else {
          g.addColorStop(0, `rgba(255, 255, 255, ${(m.alpha * 1.4 * pulse).toFixed(3)})`);
          g.addColorStop(1, 'rgba(255, 255, 255, 0)');
        }
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    _drawAcousticRibbon(t) {
      const ctx = this.ctx;
      const w = this.width;
      const h = this.height;
      const baseY = h * 0.80;
      const s = t * 0.00095;

      ctx.save();
      for (let layer = 0; layer < 2; layer++) {
        ctx.beginPath();
        const amp = layer === 0 ? 11 : 7;
        const freq = layer === 0 ? 0.0082 : 0.0115;
        const offset = layer === 0 ? 0 : 1.7;
        for (let x = 0; x <= w; x += 6) {
          const env = Math.sin((x / w) * Math.PI);
          const y = baseY + Math.sin(x * freq + s + offset) * amp * env + Math.cos(x * freq * 0.45 - s * 0.6) * 5 * env;
          if (x === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = layer === 0 ? 'rgba(15, 118, 110, 0.14)' : 'rgba(20, 23, 31, 0.07)';
        ctx.lineWidth = layer === 0 ? 1.35 : 1;
        ctx.stroke();
      }
      ctx.restore();
    }

    _renderFrame(t) {
      const ctx = this.ctx;
      if (!ctx) return;

      this._drawFallbackBackdrop(t);

      const curProgress = this.sceneElapsed / SCENE_DURATION;
      if (this.fadeFromIdx >= 0 && this.fadeProgress < 1) {
        const eFade = easeInOutSine(this.fadeProgress);
        this._drawCoverScene(this.fadeFromIdx, 1, 1);
        this._drawCoverScene(this.sceneIdx, eFade, curProgress);
      } else {
        this._drawCoverScene(this.sceneIdx, 1, curProgress);
      }

      this._drawCausticBeams(t);
      this._drawBokehMotes(t);
      this._drawAcousticRibbon(t);
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    ns.AuthReel = new AuthReel();
  });
})(window.MCP);
