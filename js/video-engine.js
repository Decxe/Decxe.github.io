/* ==========================================================================
   秒成片 · 高清 Canvas 视频渲染引擎 + MediaRecorder 成片导出 + SRT 字幕导出
   ========================================================================== */

window.MCP = window.MCP || {};

(function (ns) {
  'use strict';

  const TRANSITION_SEC = 0.45;

  /** 解析包含 *重点词* 的文案分段 */
  function parseRichSegments(text) {
    const raw = (text || '').trim();
    if (!raw) return [];
    const parts = [];
    const regex = /\*([^*]+)\*/g;
    let lastIndex = 0;
    let match;
    while ((match = regex.exec(raw)) !== null) {
      if (match.index > lastIndex) {
        parts.push({ text: raw.slice(lastIndex, match.index), highlight: false });
      }
      parts.push({ text: match[1], highlight: true });
      lastIndex = regex.lastIndex;
    }
    if (lastIndex < raw.length) {
      parts.push({ text: raw.slice(lastIndex), highlight: false });
    }
    return parts;
  }

  /** 将带高亮标记的中文/英文字符按最大像素宽度智能分行 */
  function wrapRichText(ctx, segments, maxWidth, baseFont, boldFont) {
    const chars = [];
    segments.forEach(seg => {
      // 保留英文单词完整性，中文逐字拆
      const tokens = seg.text.match(/[A-Za-z0-9]+|[\s\S]/g) || [];
      tokens.forEach(tok => {
        chars.push({ token: tok, highlight: seg.highlight });
      });
    });

    const lines = [];
    let currentLine = [];
    let currentWidth = 0;

    for (let i = 0; i < chars.length; i++) {
      const item = chars[i];
      if (item.token === '\n') {
        lines.push(currentLine);
        currentLine = [];
        currentWidth = 0;
        continue;
      }
      ctx.font = item.highlight ? boldFont : baseFont;
      const w = ctx.measureText(item.token).width;

      // 避免标点出现在行首
      const isLeadPunct = /^[，。！？、；：,.!?;:）》」】]$/.test(item.token);
      if (currentWidth + w > maxWidth && currentLine.length > 0 && !isLeadPunct) {
        lines.push(currentLine);
        currentLine = [item];
        currentWidth = w;
      } else {
        currentLine.push(item);
        currentWidth += w;
      }
    }
    if (currentLine.length > 0) lines.push(currentLine);
    return lines;
  }

  /** 绘制圆角矩形路径 */
  function roundRectPath(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  /** 缓动函数 */
  function easeOutCubic(t) {
    const x = Math.max(0, Math.min(1, t));
    return 1 - Math.pow(1 - x, 3);
  }

  function easeInOutQuad(t) {
    const x = Math.max(0, Math.min(1, t));
    return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2;
  }

  /** 绘制带 Ken Burns 运镜的 Cover 适配图片/视频 */
  function drawMediaCover(ctx, media, W, H, progress, sceneIdx, kenBurns) {
    const el = media && media.el;
    if (!el) return false;
    const nw = media.type === 'video' ? el.videoWidth : el.naturalWidth;
    const nh = media.type === 'video' ? el.videoHeight : el.naturalHeight;
    if (!nw || !nh) return false;

    const canvasAspect = W / H;
    const mediaAspect = nw / nh;
    let drawW, drawH;
    if (mediaAspect > canvasAspect) {
      drawH = H;
      drawW = H * mediaAspect;
    } else {
      drawW = W;
      drawH = W / mediaAspect;
    }

    let scale = 1.0;
    let tx = 0;
    let ty = 0;
    if (kenBurns) {
      const mode = sceneIdx % 4;
      const p = easeInOutQuad(progress);
      if (mode === 0) {
        scale = 1.02 + p * 0.1;
      } else if (mode === 1) {
        scale = 1.12 - p * 0.1;
      } else if (mode === 2) {
        scale = 1.1;
        tx = (p - 0.5) * W * 0.06;
      } else {
        scale = 1.1;
        ty = (0.5 - p) * H * 0.05;
      }
    }

    ctx.save();
    ctx.translate(W / 2 + tx, H / 2 + ty);
    ctx.scale(scale, scale);
    ctx.drawImage(el, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();
    return true;
  }

  /** 绘制 8 种电影级动态视觉背景主题 */
  function drawThemeBackground(ctx, theme, W, H, t, sceneIdx) {
    const minDim = Math.min(W, H);

    // 底层渐变
    const grad = ctx.createLinearGradient(0, 0, W * 0.65, H);
    grad.addColorStop(0, theme.bg[0]);
    grad.addColorStop(0.55, theme.bg[1]);
    grad.addColorStop(1, theme.bg[2]);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // 动态流体光球 (所有主题均有柔和环境光变化)
    const phase = t * 0.45 + sceneIdx * 1.4;
    theme.blobs.forEach((color, idx) => {
      const cx = W * (0.2 + 0.6 * ((Math.sin(phase * (0.7 + idx * 0.25) + idx * 2.1) + 1) / 2));
      const cy = H * (0.18 + 0.64 * ((Math.cos(phase * (0.55 + idx * 0.22) + idx * 1.7) + 1) / 2));
      const radius = minDim * (0.55 + 0.18 * Math.sin(phase + idx));
      const rg = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
      rg.addColorStop(0, color);
      rg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = rg;
      ctx.fillRect(0, 0, W, H);
    });

    // 主题专属精致装饰层
    if (theme.id === 'cyber') {
      // 赛博透视网格
      ctx.save();
      ctx.strokeStyle = 'rgba(34, 211, 238, 0.14)';
      ctx.lineWidth = Math.max(1, minDim * 0.0018);
      const horizonY = H * 0.62;
      const lines = 12;
      for (let i = -lines; i <= lines; i++) {
        ctx.beginPath();
        ctx.moveTo(W / 2 + i * (W * 0.045), horizonY);
        ctx.lineTo(W / 2 + i * (W * 0.22), H);
        ctx.stroke();
      }
      const scroll = (t * 0.7) % 1;
      for (let j = 0; j < 9; j++) {
        const p = Math.pow((j + scroll) / 9, 1.8);
        const y = horizonY + p * (H - horizonY);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
        ctx.stroke();
      }
      // 地平线霓虹光带
      const glow = ctx.createLinearGradient(0, horizonY - 40, 0, horizonY + 40);
      glow.addColorStop(0, 'rgba(217,70,239,0)');
      glow.addColorStop(0.5, 'rgba(217,70,239,0.22)');
      glow.addColorStop(1, 'rgba(34,211,238,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, horizonY - 40, W, 80);
      ctx.restore();
    } else if (theme.id === 'cosmos') {
      // 科技星云与星座连线
      ctx.save();
      const count = 26;
      const pts = [];
      for (let i = 0; i < count; i++) {
        const x = ((Math.sin(i * 12.9898) * 43758.5453) % 1 + 1) % 1;
        const y = ((Math.sin(i * 78.233) * 19341.231) % 1 + 1) % 1;
        const px = (x * W + Math.sin(t * 0.3 + i) * minDim * 0.03 + W) % W;
        const py = (y * H + Math.cos(t * 0.25 + i * 1.3) * minDim * 0.03 + H) % H;
        pts.push({ x: px, y: py, r: (1.2 + (i % 3) * 0.9) * (minDim / 720) });
      }
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
      ctx.lineWidth = Math.max(1, minDim * 0.0014);
      const maxDist = minDim * 0.24;
      for (let i = 0; i < pts.length; i++) {
        for (let j = i + 1; j < pts.length; j++) {
          const dx = pts[i].x - pts[j].x;
          const dy = pts[i].y - pts[j].y;
          const d = Math.hypot(dx, dy);
          if (d < maxDist) {
            ctx.globalAlpha = (1 - d / maxDist) * 0.4;
            ctx.beginPath();
            ctx.moveTo(pts[i].x, pts[i].y);
            ctx.lineTo(pts[j].x, pts[j].y);
            ctx.stroke();
          }
        }
      }
      ctx.globalAlpha = 0.85;
      ctx.fillStyle = '#e0f2fe';
      pts.forEach(p => {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.restore();
    } else if (theme.id === 'minimal') {
      // 极简杂志感网格与留白装饰框
      ctx.save();
      ctx.strokeStyle = 'rgba(24, 24, 27, 0.05)';
      ctx.lineWidth = 1;
      const step = Math.round(minDim / 10);
      for (let x = step; x < W; x += step) {
        ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
      }
      for (let y = step; y < H; y += step) {
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
      }
      const pad = minDim * 0.045;
      ctx.strokeStyle = 'rgba(24, 24, 27, 0.14)';
      ctx.lineWidth = Math.max(1.5, minDim * 0.0022);
      ctx.strokeRect(pad, pad, W - pad * 2, H - pad * 2);
      ctx.restore();
    } else if (theme.id === 'guofeng') {
      // 国风远山剪影 + 动态水墨环 + 传统朱红印章
      ctx.save();
      // 柔和墨韵同心圆
      for (let k = 0; k < 3; k++) {
        const rad = minDim * (0.22 + k * 0.12 + Math.sin(t * 0.4 + k) * 0.02);
        ctx.strokeStyle = `rgba(68, 64, 60, ${0.09 - k * 0.022})`;
        ctx.lineWidth = minDim * 0.004;
        ctx.beginPath();
        ctx.arc(W * 0.72, H * 0.34, rad, 0, Math.PI * 2);
        ctx.stroke();
      }
      // 远山层叠曲线
      for (let layer = 0; layer < 2; layer++) {
        ctx.fillStyle = layer === 0 ? 'rgba(68, 64, 60, 0.11)' : 'rgba(41, 37, 36, 0.16)';
        ctx.beginPath();
        const baseY = H * (0.72 + layer * 0.08);
        ctx.moveTo(0, H);
        for (let x = 0; x <= W; x += W / 18) {
          const y = baseY - Math.sin(x * 0.005 + layer * 2 + t * 0.15) * (H * 0.055) - Math.cos(x * 0.011 + layer) * (H * 0.028);
          ctx.lineTo(x, y);
        }
        ctx.lineTo(W, H);
        ctx.closePath();
        ctx.fill();
      }
      // 右上角朱红印章
      const sealSize = minDim * 0.058;
      const sx = W - minDim * 0.11;
      const sy = H * 0.08;
      ctx.fillStyle = 'rgba(185, 28, 28, 0.82)';
      roundRectPath(ctx, sx, sy, sealSize, sealSize, sealSize * 0.14);
      ctx.fill();
      ctx.fillStyle = '#faf5ee';
      ctx.font = `700 ${Math.round(sealSize * 0.56)}px "PingFang SC","Microsoft YaHei",serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('片', sx + sealSize / 2, sy + sealSize / 2 + 1);
      ctx.restore();
    } else if (theme.id === 'cinema') {
      // 电影胶片聚光 + 上下电影黑边暗角
      ctx.save();
      const vig = ctx.createRadialGradient(W / 2, H / 2, minDim * 0.2, W / 2, H / 2, Math.max(W, H) * 0.72);
      vig.addColorStop(0, 'rgba(0,0,0,0)');
      vig.addColorStop(1, 'rgba(0,0,0,0.62)');
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, W, H);
      // 精致电影暗金细线
      const barH = Math.round(H * 0.045);
      ctx.fillStyle = 'rgba(0,0,0,0.72)';
      ctx.fillRect(0, 0, W, barH);
      ctx.fillRect(0, H - barH, W, barH);
      ctx.restore();
    } else if (theme.id === 'dopamine') {
      // 多巴胺漂浮潮流几何图形
      ctx.save();
      for (let i = 0; i < 7; i++) {
        const px = W * ((i * 0.19 + 0.1) % 1) + Math.sin(t * 0.8 + i) * minDim * 0.04;
        const py = H * ((i * 0.27 + 0.15) % 1) + Math.cos(t * 0.7 + i * 1.4) * minDim * 0.04;
        const sz = minDim * (0.045 + (i % 3) * 0.022);
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(t * 0.35 * (i % 2 === 0 ? 1 : -1) + i);
        ctx.strokeStyle = i % 2 === 0 ? 'rgba(254, 240, 138, 0.28)' : 'rgba(56, 189, 248, 0.28)';
        ctx.lineWidth = Math.max(2, minDim * 0.004);
        if (i % 2 === 0) {
          ctx.beginPath(); ctx.arc(0, 0, sz, 0, Math.PI * 2); ctx.stroke();
        } else {
          roundRectPath(ctx, -sz, -sz, sz * 2, sz * 2, sz * 0.35);
          ctx.stroke();
        }
        ctx.restore();
      }
      ctx.restore();
    } else {
      // aurora & sunset 漂浮光斑微粒
      ctx.save();
      for (let i = 0; i < 18; i++) {
        const seedX = ((Math.sin(i * 45.23) * 10000) % 1 + 1) % 1;
        const seedY = ((Math.cos(i * 91.17) * 10000) % 1 + 1) % 1;
        const px = (seedX * W + Math.sin(t * 0.4 + i) * minDim * 0.05 + W) % W;
        const py = ((seedY * H - t * minDim * 0.025 * (0.5 + (i % 3) * 0.3)) % H + H) % H;
        const rad = minDim * (0.004 + (i % 4) * 0.003);
        ctx.fillStyle = theme.id === 'sunset'
          ? `rgba(254, 243, 199, ${0.15 + (i % 3) * 0.12})`
          : `rgba(167, 243, 208, ${0.14 + (i % 3) * 0.11})`;
        ctx.beginPath();
        ctx.arc(px, py, rad, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  /** 视频渲染引擎类 */
  class VideoRenderer {
    constructor() {
      this.scratchA = document.createElement('canvas');
      this.scratchB = document.createElement('canvas');
    }

    _ensureScratch(W, H) {
      if (this.scratchA.width !== W || this.scratchA.height !== H) {
        this.scratchA.width = W;
        this.scratchA.height = H;
        this.scratchB.width = W;
        this.scratchB.height = H;
      }
    }

    /** 根据当前时间 t 定位分镜索引与分镜内进度 */
    locateScene(scenes, t) {
      if (!scenes || !scenes.length) {
        return { index: 0, localTime: 0, progress: 0, totalDuration: 0 };
      }
      let cursor = 0;
      let total = 0;
      scenes.forEach(s => { total += Math.max(0.5, Number(s.duration) || 3); });
      const clampedT = Math.max(0, Math.min(total, t));

      for (let i = 0; i < scenes.length; i++) {
        const d = Math.max(0.5, Number(scenes[i].duration) || 3);
        if (clampedT <= cursor + d || i === scenes.length - 1) {
          const localTime = Math.max(0, clampedT - cursor);
          return {
            index: i,
            scene: scenes[i],
            localTime,
            duration: d,
            progress: Math.max(0, Math.min(1, localTime / d)),
            totalDuration: total
          };
        }
        cursor += d;
      }
      return { index: 0, scene: scenes[0], localTime: 0, duration: 3, progress: 0, totalDuration: total };
    }

    /** 渲染单镜画面背景层（主题 + 可选上传图片/视频 + 遮罩） */
    _renderSceneVisual(ctx, state, scene, sceneIdx, localProgress, globalTime, W, H) {
      const theme = ns.TEMPLATES.VISUAL_THEMES.find(th => th.id === state.themeId) || ns.TEMPLATES.VISUAL_THEMES[0];
      drawThemeBackground(ctx, theme, W, H, globalTime, sceneIdx);

      // 若该分镜有上传图片/视频素材
      if (scene && scene.media && scene.media.el) {
        const drew = drawMediaCover(ctx, scene.media, W, H, localProgress, sceneIdx, state.kenBurns);
        if (drew && state.scrimOpacity > 0) {
          const scrim = ctx.createLinearGradient(0, 0, 0, H);
          const op = state.scrimOpacity / 100;
          scrim.addColorStop(0, `rgba(6, 9, 15, ${op * 0.95})`);
          scrim.addColorStop(0.5, `rgba(6, 9, 15, ${op * 0.58})`);
          scrim.addColorStop(1, `rgba(6, 9, 15, ${Math.min(0.92, op * 1.15)})`);
          ctx.fillStyle = scrim;
          ctx.fillRect(0, 0, W, H);
        }
      }
    }

    /** 渲染完整帧（含转场、标题栏、声波、花字字幕、进度条、水印、可选预览安全区） */
    renderFrame(canvas, state, globalTime, options = {}) {
      const ctx = canvas.getContext('2d');
      const W = canvas.width;
      const H = canvas.height;
      const minDim = Math.min(W, H);
      const scenes = state.scenes || [];
      const theme = ns.TEMPLATES.VISUAL_THEMES.find(th => th.id === state.themeId) || ns.TEMPLATES.VISUAL_THEMES[0];
      const loc = this.locateScene(scenes, globalTime);
      const scene = loc.scene;
      const hasMedia = !!(scene && scene.media && scene.media.el);
      const effectiveLight = theme.isLight && !hasMedia;

      ctx.clearRect(0, 0, W, H);

      // 1. 画面背景层 + 转场过渡
      const trans = state.transition || 'fade';
      if (trans !== 'none' && loc.index > 0 && loc.localTime < TRANSITION_SEC) {
        this._ensureScratch(W, H);
        const ctxA = this.scratchA.getContext('2d');
        const ctxB = this.scratchB.getContext('2d');
        const prevScene = scenes[loc.index - 1];
        const p = easeOutCubic(loc.localTime / TRANSITION_SEC);

        this._renderSceneVisual(ctxA, state, prevScene, loc.index - 1, 1, globalTime, W, H);
        this._renderSceneVisual(ctxB, state, scene, loc.index, loc.progress, globalTime, W, H);

        ctx.drawImage(this.scratchA, 0, 0);
        ctx.save();
        if (trans === 'fade') {
          ctx.globalAlpha = p;
          ctx.drawImage(this.scratchB, 0, 0);
        } else if (trans === 'zoom') {
          ctx.globalAlpha = p;
          const sc = 1.12 - p * 0.12;
          ctx.translate(W / 2, H / 2);
          ctx.scale(sc, sc);
          ctx.drawImage(this.scratchB, -W / 2, -H / 2);
        } else if (trans === 'slide') {
          const offset = (1 - p) * W;
          ctx.drawImage(this.scratchB, offset, 0);
        } else if (trans === 'wipe') {
          ctx.beginPath();
          ctx.rect(0, 0, W * p, H);
          ctx.clip();
          ctx.drawImage(this.scratchB, 0, 0);
        }
        ctx.restore();
      } else {
        this._renderSceneVisual(ctx, state, scene, loc.index, loc.progress, globalTime, W, H);
      }

      // 2. 顶部吸睛标题栏
      if (state.showHeadline && (state.headline || state.subheadline)) {
        this._drawHeadline(ctx, state, theme, effectiveLight, W, H, minDim, globalTime, options);
      }

      // 3. 动态音频律动频谱条
      if (state.showWaveform) {
        this._drawWaveform(ctx, theme, effectiveLight, W, H, minDim, globalTime, state.subtitlePosition);
      }

      // 4. 爆款同步花字字幕
      if (scene && scene.text) {
        this._drawSubtitle(ctx, state, theme, effectiveLight, scene.text, loc.progress, loc.localTime, W, H, minDim, options);
      }

      // 5. 底部精致全局进度细条
      if (loc.totalDuration > 0) {
        const pct = Math.max(0, Math.min(1, globalTime / loc.totalDuration));
        const barH = Math.max(4, Math.round(minDim * 0.0055));
        ctx.fillStyle = effectiveLight ? 'rgba(0,0,0,0.1)' : 'rgba(255,255,255,0.14)';
        ctx.fillRect(0, H - barH, W, barH);
        const pg = ctx.createLinearGradient(0, 0, W, 0);
        pg.addColorStop(0, '#07c160');
        pg.addColorStop(0.5, theme.accent);
        pg.addColorStop(1, '#6366f1');
        ctx.fillStyle = pg;
        ctx.fillRect(0, H - barH, W * pct, barH);
      }

      // 6. 角落品牌水印
      if (state.showWatermark && state.watermarkText) {
        ctx.save();
        const wmFont = Math.round(minDim * 0.025);
        ctx.font = `600 ${wmFont}px "PingFang SC","Microsoft YaHei",sans-serif`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillStyle = effectiveLight ? 'rgba(24,24,27,0.45)' : 'rgba(255,255,255,0.52)';
        ctx.fillText(state.watermarkText, Math.round(minDim * 0.045), Math.round(minDim * 0.04));
        ctx.restore();
      }

      // 7. 预览专用：平台安全区辅助线（导出视频时不绘制）
      if (options.showSafeGuide) {
        this._drawSafeGuide(ctx, W, H, minDim);
      }
    }

    _drawHeadline(ctx, state, theme, effectiveLight, W, H, minDim, t, options = {}) {
      ctx.save();
      const isPortrait = H > W;
      const topY = isPortrait ? H * 0.105 : H * 0.085;
      // 静态预览或第0帧封面也始终清晰可见，播放时带轻柔缓入
      const enter = options.staticPreview ? 1 : (0.72 + 0.28 * easeOutCubic(Math.min(1, t / 0.45)));
      ctx.globalAlpha = enter;
      ctx.translate(0, (1 - enter) * -minDim * 0.015);

      // 副标题胶囊标签
      if (state.subheadline) {
        const subSize = Math.round(minDim * 0.028);
        ctx.font = `700 ${subSize}px "PingFang SC","Microsoft YaHei",sans-serif`;
        const tw = ctx.measureText(state.subheadline).width;
        const padX = subSize * 0.9;
        const pillH = subSize * 1.9;
        const pillW = tw + padX * 2;
        const px = (W - pillW) / 2;

        ctx.fillStyle = effectiveLight ? 'rgba(5, 150, 105, 0.14)' : 'rgba(7, 193, 96, 0.22)';
        ctx.strokeStyle = effectiveLight ? 'rgba(5, 150, 105, 0.4)' : 'rgba(74, 222, 128, 0.5)';
        ctx.lineWidth = Math.max(1.5, minDim * 0.002);
        roundRectPath(ctx, px, topY, pillW, pillH, pillH / 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = effectiveLight ? '#047857' : '#86efac';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(state.subheadline, W / 2, topY + pillH / 2 + 1);
      }

      // 主标题
      if (state.headline) {
        const headSize = Math.round(minDim * (isPortrait ? 0.056 : 0.05));
        ctx.font = `800 ${headSize}px "PingFang SC","Microsoft YaHei",sans-serif`;
        const titleY = topY + (state.subheadline ? minDim * 0.085 : 0);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';

        const maxW = W * 0.86;
        const lines = wrapRichText(ctx, [{ text: state.headline, highlight: false }], maxW, ctx.font, ctx.font);
        const lineH = headSize * 1.28;

        lines.slice(0, 2).forEach((line, idx) => {
          const text = line.map(c => c.token).join('');
          const ly = titleY + idx * lineH;
          if (!effectiveLight) {
            ctx.shadowColor = 'rgba(0,0,0,0.55)';
            ctx.shadowBlur = headSize * 0.4;
            ctx.shadowOffsetY = 3;
          }
          ctx.fillStyle = effectiveLight ? '#18181b' : '#ffffff';
          ctx.fillText(text, W / 2, ly);
        });
      }

      ctx.restore();
    }

    _drawWaveform(ctx, theme, effectiveLight, W, H, minDim, t, subPos) {
      ctx.save();
      const bars = 28;
      const totalW = Math.min(W * 0.55, minDim * 0.56);
      const barW = Math.max(3, totalW / (bars * 1.85));
      const gap = (totalW - bars * barW) / (bars - 1);
      const maxH = minDim * 0.052;
      const startX = (W - totalW) / 2;
      const centerY = subPos === 'bottom' ? H * 0.895 : H * 0.87;

      for (let i = 0; i < bars; i++) {
        const norm = Math.abs(i - (bars - 1) / 2) / ((bars - 1) / 2);
        const env = 1 - norm * 0.65;
        const wave = (Math.sin(t * 7.5 + i * 0.65) + Math.cos(t * 4.3 - i * 0.42) + 2) / 4;
        const bh = Math.max(barW, maxH * (0.18 + wave * 0.82) * env);
        const x = startX + i * (barW + gap);
        ctx.fillStyle = effectiveLight
          ? `rgba(5, 150, 105, ${0.28 + wave * 0.35})`
          : theme.accent;
        ctx.globalAlpha = effectiveLight ? 0.65 : (0.45 + wave * 0.45);
        roundRectPath(ctx, x, centerY - bh / 2, barW, bh, barW / 2);
        ctx.fill();
      }
      ctx.restore();
    }

    _drawSubtitle(ctx, state, theme, effectiveLight, rawText, sceneProgress, localTime, W, H, minDim, options = {}) {
      ctx.save();
      const style = state.subtitleStyle || 'karaoke';
      const scalePct = (state.fontSizePct || 100) / 100;
      const isPortrait = H > W;
      const basePx = Math.round(minDim * (isPortrait ? 0.056 : 0.048) * scalePct);
      const boldPx = Math.round(basePx * 1.1);
      const baseFont = `700 ${basePx}px "PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif`;
      const boldFont = `800 ${boldPx}px "PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif`;

      const segments = parseRichSegments(rawText);
      const maxW = W * (isPortrait ? 0.84 : 0.80);
      const lines = wrapRichText(ctx, segments, maxW, baseFont, boldFont);
      const lineH = basePx * 1.45;
      const blockH = lines.length * lineH;

      // 字幕垂直锚点
      let centerY;
      if (state.subtitlePosition === 'top') {
        centerY = H * (state.showHeadline ? 0.34 : 0.22);
      } else if (state.subtitlePosition === 'center') {
        centerY = H * 0.54;
      } else {
        centerY = H * (isPortrait ? 0.72 : 0.74);
      }

      // 弹入微动效（静态预览与首帧封面保持清晰可读，不隐形）
      const anim = options.staticPreview ? 1 : (0.7 + 0.3 * easeOutCubic(Math.min(1, localTime / 0.25)));
      const yOffset = (1 - anim) * minDim * 0.02;
      ctx.globalAlpha = anim;

      const startY = centerY - blockH / 2 + yOffset;

      // 毛玻璃背景卡片（glass-card 样式）
      if (style === 'glass-card') {
        let maxLineW = 0;
        lines.forEach(line => {
          let lw = 0;
          line.forEach(ch => {
            ctx.font = ch.highlight ? boldFont : baseFont;
            lw += ctx.measureText(ch.token).width;
          });
          if (lw > maxLineW) maxLineW = lw;
        });
        const padX = basePx * 0.75;
        const padY = basePx * 0.42;
        const boxW = Math.min(W * 0.92, maxLineW + padX * 2);
        const boxH = blockH + padY * 2;
        const bx = (W - boxW) / 2;
        const by = startY - padY;

        ctx.fillStyle = effectiveLight ? 'rgba(255,255,255,0.82)' : 'rgba(11, 15, 25, 0.72)';
        ctx.strokeStyle = effectiveLight ? 'rgba(24,24,27,0.12)' : 'rgba(255, 255, 255, 0.18)';
        ctx.lineWidth = Math.max(1.5, minDim * 0.0022);
        roundRectPath(ctx, bx, by, boxW, boxH, basePx * 0.42);
        ctx.fill();
        ctx.stroke();
      }

      // 统计总字数用于卡拉OK逐字高亮进度
      let totalChars = 0;
      lines.forEach(l => { totalChars += l.length; });
      const effectiveProgress = options.staticPreview && sceneProgress < 0.05 ? 0.48 : sceneProgress;
      const activeCharLimit = Math.ceil(totalChars * Math.min(1, effectiveProgress * 1.12));
      let charCounter = 0;

      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';

      lines.forEach((line, lIdx) => {
        let lineW = 0;
        const measured = line.map(ch => {
          ctx.font = ch.highlight ? boldFont : baseFont;
          const w = ctx.measureText(ch.token).width;
          lineW += w;
          return { ...ch, w };
        });

        let cursorX = (W - lineW) / 2;
        const y = startY + lIdx * lineH + lineH / 2;

        measured.forEach(ch => {
          charCounter++;
          const isSung = charCounter <= activeCharLimit;
          ctx.font = ch.highlight ? boldFont : baseFont;

          // 颜色策略
          let fillColor = effectiveLight ? '#18181b' : '#ffffff';
          let strokeColor = effectiveLight ? 'rgba(255,255,255,0.85)' : 'rgba(0,0,0,0.86)';
          let strokeW = Math.max(3, basePx * 0.14);

          if (style === 'viral-yellow') {
            fillColor = ch.highlight ? '#4ade80' : '#facc15';
            strokeColor = '#09090b';
            strokeW = Math.max(4, basePx * 0.18);
          } else if (style === 'karaoke') {
            if (ch.highlight) {
              fillColor = isSung ? theme.highlight : (effectiveLight ? '#059669' : '#fde047');
            } else {
              fillColor = isSung
                ? (effectiveLight ? '#059669' : '#4ade80')
                : (effectiveLight ? 'rgba(24,24,27,0.42)' : 'rgba(255,255,255,0.62)');
            }
            strokeW = effectiveLight ? 0 : Math.max(3, basePx * 0.13);
          } else if (style === 'glass-card') {
            fillColor = ch.highlight ? (effectiveLight ? '#dc2626' : theme.highlight) : (effectiveLight ? '#18181b' : '#ffffff');
            strokeW = 0;
          } else if (style === 'cinema-clean') {
            fillColor = ch.highlight ? theme.highlight : (effectiveLight ? '#18181b' : '#f8fafc');
            strokeW = effectiveLight ? 0 : Math.max(2, basePx * 0.08);
          } else {
            // classic-outline
            fillColor = ch.highlight ? theme.highlight : (effectiveLight ? '#18181b' : '#ffffff');
            strokeW = effectiveLight ? 0 : Math.max(3.5, basePx * 0.16);
          }

          if (strokeW > 0) {
            ctx.lineJoin = 'round';
            ctx.lineWidth = strokeW;
            ctx.strokeStyle = strokeColor;
            ctx.strokeText(ch.token, cursorX, y);
          } else if (!effectiveLight) {
            ctx.shadowColor = 'rgba(0,0,0,0.45)';
            ctx.shadowBlur = basePx * 0.22;
            ctx.shadowOffsetY = 2;
          }

          ctx.fillStyle = fillColor;
          ctx.fillText(ch.token, cursorX, y);
          ctx.shadowBlur = 0;
          ctx.shadowOffsetY = 0;
          cursorX += ch.w;
        });
      });

      ctx.restore();
    }

    /** 预览专用：抖音/微信视频号安全区参考线 */
    _drawSafeGuide(ctx, W, H, minDim) {
      ctx.save();
      ctx.strokeStyle = 'rgba(244, 63, 94, 0.65)';
      ctx.lineWidth = Math.max(1.5, minDim * 0.0025);
      ctx.setLineDash([8, 6]);

      const padX = W * 0.06;
      const topSafe = H * 0.11;
      const botSafe = H * 0.18;
      ctx.strokeRect(padX, topSafe, W - padX * 2, H - topSafe - botSafe);

      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(244, 63, 94, 0.78)';
      const fs = Math.round(minDim * 0.022);
      ctx.font = `600 ${fs}px "PingFang SC",sans-serif`;
      ctx.fillText('安全显示区（避免被点赞/底部文案遮挡）', padX + 8, topSafe + fs + 4);

      // 模拟右侧点赞互动按钮区（竖屏时）
      if (H > W) {
        ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
        const rx = W - W * 0.095;
        for (let i = 0; i < 4; i++) {
          ctx.beginPath();
          ctx.arc(rx, H * (0.55 + i * 0.075), minDim * 0.028, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.restore();
    }

    /** 选择浏览器最佳原生视频编码 MIME 类型（优先 MP4，兼容 WebM） */
    pickBestMimeType() {
      const candidates = [
        { mime: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', ext: 'mp4' },
        { mime: 'video/mp4;codecs=avc1.4D401E,mp4a.40.2', ext: 'mp4' },
        { mime: 'video/mp4', ext: 'mp4' },
        { mime: 'video/webm;codecs=vp9,opus', ext: 'webm' },
        { mime: 'video/webm;codecs=vp8,opus', ext: 'webm' },
        { mime: 'video/webm', ext: 'webm' }
      ];
      if (typeof MediaRecorder === 'undefined') return null;
      for (const c of candidates) {
        if (MediaRecorder.isTypeSupported(c.mime)) return c;
      }
      return { mime: '', ext: 'webm' };
    }

    /**
     * 一键真实视频导出（支持离屏高清 Canvas + Web Audio 混音 + 云端配音/自录配音/可选系统语音采集）
     */
    async exportVideo(state, audioEngine, options = {}) {
      const { onProgress, signal, browserAudioMode = 'bgm-only' } = options;

      const ratioObj = ns.TEMPLATES.ASPECT_RATIOS.find(r => r.id === state.ratio) || ns.TEMPLATES.ASPECT_RATIOS[0];
      const [W, H] = ratioObj.dims[state.quality] || ratioObj.dims[720];
      const fps = state.fps || 30;
      const scenes = state.scenes.map(s => ({ ...s }));
      if (!scenes.length) throw new Error('请先输入至少一条分镜文案');

      const report = (pct, msg) => {
        if (onProgress) onProgress(Math.round(pct), msg);
      };

      // 1. 准备音频素材（云端 TTS 按分镜合成并自动校准镜头时长）
      const sceneVoiceBuffers = [];
      let hasVoiceAudio = false;

      if (state.ttsMode === 'cloud') {
        const profile = ns.TEMPLATES.VOICE_PROFILES.find(v => v.id === state.voiceId) || ns.TEMPLATES.VOICE_PROFILES[0];
        for (let i = 0; i < scenes.length; i++) {
          if (signal && signal.aborted) throw new Error('ABORTED');
          report((i / scenes.length) * 18, `正在合成云端 AI 配音 (${i + 1}/${scenes.length})...`);
          const buf = await audioEngine.synthesizeCloudTTS(scenes[i].text, profile, state.voiceRate, state.apiConfig);
          sceneVoiceBuffers.push(buf);
          if (buf && buf.duration) {
            hasVoiceAudio = true;
            // 音画精准对齐：镜头时长不短于配音时长 + 0.35s 停顿
            scenes[i].duration = Math.max(scenes[i].duration, Math.round((buf.duration + 0.35) * 10) / 10);
          }
        }
      } else if (state.ttsMode === 'custom' && audioEngine.customVoiceBuffer) {
        hasVoiceAudio = true;
      }

      // 计算最终总时长
      let totalDuration = 0;
      const sceneStarts = [];
      scenes.forEach(s => {
        sceneStarts.push(totalDuration);
        totalDuration += Math.max(0.5, Number(s.duration) || 3);
      });

      // 2. 若用户选择了「捕获当前标签页系统配音」
      let tabCaptureStream = null;
      if (state.ttsMode === 'browser' && browserAudioMode === 'capture-tab') {
        if (navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) {
          report(10, '请在浏览器弹窗选择当前标签页并勾选「共享标签页音频」...');
          try {
            tabCaptureStream = await navigator.mediaDevices.getDisplayMedia({
              video: true,
              audio: true,
              preferCurrentTab: true
            });
            // 我们只需要其中的音频轨，立即释放多余视频捕获轨
            tabCaptureStream.getVideoTracks().forEach(t => t.stop());
            if (tabCaptureStream.getAudioTracks().length > 0) {
              hasVoiceAudio = true;
            }
          } catch (err) {
            console.warn('Tab audio capture cancelled, falling back to BGM only:', err);
            tabCaptureStream = null;
          }
        }
      }

      if (signal && signal.aborted) {
        if (tabCaptureStream) tabCaptureStream.getTracks().forEach(t => t.stop());
        throw new Error('ABORTED');
      }

      // 3. 创建高清离屏画布与混音上下文
      report(20, `正在初始化 ${W}×${H} ${fps}fps 渲染管线...`);
      const exportCanvas = document.createElement('canvas');
      exportCanvas.width = W;
      exportCanvas.height = H;

      const AC = window.AudioContext || window.webkitAudioContext;
      const exportAudioCtx = new AC();
      if (exportAudioCtx.state === 'suspended') {
        await exportAudioCtx.resume();
      }
      const destNode = exportAudioCtx.createMediaStreamDestination();

      // 加入微弱静音载波，确保即使无 BGM/人声时音轨流也保持活跃不中断
      const silentOsc = exportAudioCtx.createOscillator();
      const silentGain = exportAudioCtx.createGain();
      silentGain.gain.value = 0.00001;
      silentOsc.connect(silentGain);
      silentGain.connect(destNode);
      silentOsc.start();

      const startAudioTime = exportAudioCtx.currentTime + 0.08;

      // 调度 BGM
      const bgmHandle = audioEngine.scheduleBGM(
        exportAudioCtx,
        destNode,
        state.bgmId,
        startAudioTime,
        totalDuration,
        state.bgmVolume / 100,
        state.bgmDucking,
        hasVoiceAudio
      );

      // 调度云端 TTS 分镜音频
      const voiceNodes = [];
      if (state.ttsMode === 'cloud') {
        sceneVoiceBuffers.forEach((buf, idx) => {
          if (!buf) return;
          const src = exportAudioCtx.createBufferSource();
          const gain = exportAudioCtx.createGain();
          src.buffer = buf;
          gain.gain.value = (state.voiceVolume || 100) / 100;
          src.connect(gain);
          gain.connect(destNode);
          src.start(startAudioTime + sceneStarts[idx]);
          voiceNodes.push(src);
        });
      } else if (state.ttsMode === 'custom' && audioEngine.customVoiceBuffer) {
        const src = exportAudioCtx.createBufferSource();
        const gain = exportAudioCtx.createGain();
        src.buffer = audioEngine.customVoiceBuffer;
        gain.gain.value = (state.voiceVolume || 100) / 100;
        src.connect(gain);
        gain.connect(destNode);
        src.start(startAudioTime);
        voiceNodes.push(src);
      } else if (tabCaptureStream && tabCaptureStream.getAudioTracks().length > 0) {
        const tabSource = exportAudioCtx.createMediaStreamSource(tabCaptureStream);
        tabSource.connect(destNode);
      }

      // 若有视频类型素材，确保重置到起点并尝试静音播放
      const mediaVideos = [];
      scenes.forEach(sc => {
        if (sc.media && sc.media.type === 'video' && sc.media.el) {
          sc.media.el.muted = true;
          sc.media.el.currentTime = 0;
          sc.media.el.play().catch(() => {});
          mediaVideos.push(sc.media.el);
        }
      });

      // 4. 合并音视频轨并启动 MediaRecorder
      const canvasStream = exportCanvas.captureStream(fps);
      const combinedStream = new MediaStream([
        ...canvasStream.getVideoTracks(),
        ...destNode.stream.getAudioTracks()
      ]);

      const chosen = this.pickBestMimeType();
      if (!chosen) throw new Error('当前浏览器不支持 MediaRecorder 视频录制，请使用新版 Chrome 或 Edge');

      const bitrate = state.quality >= 1080 ? 6000000 : 3500000;
      const recorderOpts = chosen.mime
        ? { mimeType: chosen.mime, videoBitsPerSecond: bitrate, audioBitsPerSecond: 128000 }
        : { videoBitsPerSecond: bitrate };

      const recorder = new MediaRecorder(combinedStream, recorderOpts);
      const chunks = [];
      recorder.ondataavailable = e => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };

      const renderState = { ...state, scenes };
      const profile = ns.TEMPLATES.VOICE_PROFILES.find(v => v.id === state.voiceId) || ns.TEMPLATES.VOICE_PROFILES[0];

      return new Promise((resolve, reject) => {
        let rafId = null;
        let lastSpokenIdx = -1;
        let finished = false;

        const cleanup = () => {
          if (rafId) cancelAnimationFrame(rafId);
          bgmHandle.stop();
          voiceNodes.forEach(n => { try { n.stop(); } catch (e) { /* ignore */ } });
          try { silentOsc.stop(); } catch (e) { /* ignore */ }
          audioEngine.stopBrowserSpeech();
          mediaVideos.forEach(v => { try { v.pause(); } catch (e) { /* ignore */ } });
          if (tabCaptureStream) {
            tabCaptureStream.getTracks().forEach(t => t.stop());
          }
          combinedStream.getTracks().forEach(t => t.stop());
          exportAudioCtx.close().catch(() => {});
        };

        if (signal) {
          signal.addEventListener('abort', () => {
            if (finished) return;
            finished = true;
            try { if (recorder.state !== 'inactive') recorder.stop(); } catch (e) { /* ignore */ }
            cleanup();
            reject(new Error('ABORTED'));
          }, { once: true });
        }

        recorder.onerror = err => {
          if (finished) return;
          finished = true;
          cleanup();
          reject(err.error || new Error('视频录制编码异常'));
        };

        recorder.onstop = () => {
          if (finished && signal && signal.aborted) return;
          finished = true;
          cleanup();
          const mimeOut = recorder.mimeType || chosen.mime || 'video/webm';
          const extOut = mimeOut.includes('mp4') ? 'mp4' : 'webm';
          const blob = new Blob(chunks, { type: mimeOut });
          const url = URL.createObjectURL(blob);
          report(100, '成片封装完成！');
          resolve({
            blob,
            url,
            mimeType: mimeOut,
            ext: extOut,
            width: W,
            height: H,
            fps,
            duration: totalDuration,
            sizeBytes: blob.size
          });
        };

        // 绘制首帧后启动录制
        this.renderFrame(exportCanvas, renderState, 0, { showSafeGuide: false });
        recorder.start(200);
        const wallStart = performance.now();

        const step = () => {
          if (finished) return;
          const elapsed = (performance.now() - wallStart) / 1000;

          // 如果处于捕获标签页系统人声模式，逐镜同步触发浏览器语音朗读
          if (tabCaptureStream && state.ttsMode === 'browser') {
            const loc = this.locateScene(scenes, elapsed);
            if (loc.index !== lastSpokenIdx && elapsed < totalDuration) {
              lastSpokenIdx = loc.index;
              audioEngine.speakBrowser(scenes[loc.index].text, profile, {
                rate: state.voiceRate,
                pitch: state.voicePitch,
                volume: (state.voiceVolume || 100) / 100,
                sysVoiceOverride: state.sysVoiceOverride
              });
            }
          }

          if (elapsed >= totalDuration) {
            this.renderFrame(exportCanvas, renderState, totalDuration, { showSafeGuide: false });
            report(98, '正在封装高清视频文件...');
            setTimeout(() => {
              if (recorder.state !== 'inactive') recorder.stop();
            }, 140);
            return;
          }

          this.renderFrame(exportCanvas, renderState, elapsed, { showSafeGuide: false });
          const pct = 20 + (elapsed / totalDuration) * 76;
          report(pct, `正在逐帧渲染 ${W}×${H} 成片 (${elapsed.toFixed(1)}s / ${totalDuration.toFixed(1)}s)...`);
          rafId = requestAnimationFrame(step);
        };

        rafId = requestAnimationFrame(step);
      });
    }

    /** 导出标准 UTF-8 SRT 字幕文本 */
    generateSRT(scenes) {
      const fmt = sec => {
        const ms = Math.round((sec % 1) * 1000);
        const totalSec = Math.floor(sec);
        const s = totalSec % 60;
        const m = Math.floor(totalSec / 60) % 60;
        const h = Math.floor(totalSec / 3600);
        const pad2 = n => String(n).padStart(2, '0');
        const pad3 = n => String(n).padStart(3, '0');
        return `${pad2(h)}:${pad2(m)}:${pad2(s)},${pad3(ms)}`;
      };
      let cursor = 0;
      const blocks = [];
      (scenes || []).forEach((sc, idx) => {
        const dur = Math.max(0.5, Number(sc.duration) || 3);
        const clean = (sc.text || '').replace(/\*/g, '').trim();
        blocks.push(`${idx + 1}\n${fmt(cursor)} --> ${fmt(cursor + dur)}\n${clean}\n`);
        cursor += dur;
      });
      return blocks.join('\n');
    }
  }

  ns.VideoRenderer = VideoRenderer;
})(window.MCP);
