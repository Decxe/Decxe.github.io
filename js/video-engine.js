/* ==========================================================================
   絮帧 · 高清 Canvas 视频渲染引擎 + 动态信息图引擎 + MP4/SRT 导出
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

  /** 普通文本换行辅助（用于导图卡片内部排版） */
  function wrapPlainText(ctx, text, maxWidth, maxLines = 3) {
    const raw = String(text || '').trim();
    if (!raw) return [];
    const tokens = raw.match(/[A-Za-z0-9]+|[\s\S]/g) || [];
    const lines = [];
    let cur = '';
    for (let i = 0; i < tokens.length; i++) {
      const test = cur + tokens[i];
      if (ctx.measureText(test).width > maxWidth && cur.length > 0) {
        lines.push(cur);
        cur = tokens[i];
        if (lines.length >= maxLines - 1) {
          // 剩余拼到最后一行并截断
          let rest = cur + tokens.slice(i + 1).join('');
          while (rest.length > 1 && ctx.measureText(rest + '…').width > maxWidth) {
            rest = rest.slice(0, -1);
          }
          lines.push(rest + (rest.length < (cur + tokens.slice(i + 1).join('')).length ? '…' : ''));
          return lines;
        }
      } else {
        cur = test;
      }
    }
    if (cur) lines.push(cur);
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
      if (mode === 0) scale = 1.02 + p * 0.1;
      else if (mode === 1) scale = 1.12 - p * 0.1;
      else if (mode === 2) { scale = 1.1; tx = (p - 0.5) * W * 0.06; }
      else { scale = 1.1; ty = (0.5 - p) * H * 0.05; }
    }

    ctx.save();
    ctx.translate(W / 2 + tx, H / 2 + ty);
    ctx.scale(scale, scale);
    ctx.drawImage(el, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();
    return true;
  }

  /** 绘制矢量小图标（用于思维导图与清单卡，无 Emoji 字体失真） */
  function drawVectorBadgeIcon(ctx, typeIdx, cx, cy, r, color) {
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#ffffff';
    ctx.fillStyle = '#ffffff';
    ctx.lineWidth = Math.max(1.8, r * 0.16);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const k = r * 0.48;
    const mod = typeIdx % 4;
    if (mod === 0) {
      // 对勾 Check
      ctx.beginPath();
      ctx.moveTo(cx - k * 0.75, cy + k * 0.05);
      ctx.lineTo(cx - k * 0.15, cy + k * 0.65);
      ctx.lineTo(cx + k * 0.85, cy - k * 0.55);
      ctx.stroke();
    } else if (mod === 1) {
      // 镜头/眼睛
      ctx.beginPath();
      ctx.arc(cx, cy, k * 0.45, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, k * 0.16, 0, Math.PI * 2);
      ctx.fill();
    } else if (mod === 2) {
      // 闪电/星芒
      ctx.beginPath();
      ctx.moveTo(cx, cy - k * 0.8);
      ctx.lineTo(cx + k * 0.25, cy - k * 0.25);
      ctx.lineTo(cx + k * 0.8, cy);
      ctx.lineTo(cx + k * 0.25, cy + k * 0.25);
      ctx.lineTo(cx, cy + k * 0.8);
      ctx.lineTo(cx - k * 0.25, cy + k * 0.25);
      ctx.lineTo(cx - k * 0.8, cy);
      ctx.lineTo(cx - k * 0.25, cy - k * 0.25);
      ctx.closePath();
      ctx.fill();
    } else {
      // 人物/靶心
      ctx.beginPath();
      ctx.arc(cx, cy - k * 0.28, k * 0.34, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.arc(cx, cy + k * 0.65, k * 0.55, Math.PI * 1.15, Math.PI * 1.85);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** 绘制 9 种电影级动态视觉背景主题 */
  function drawThemeBackground(ctx, theme, W, H, t, sceneIdx) {
    const minDim = Math.min(W, H);

    const grad = ctx.createLinearGradient(0, 0, W * 0.65, H);
    grad.addColorStop(0, theme.bg[0]);
    grad.addColorStop(0.55, theme.bg[1]);
    grad.addColorStop(1, theme.bg[2]);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);

    // 动态流体光球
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

    if (theme.id === 'ivory-board') {
      // 高级浅色建筑纸感导图板：极淡点阵 + 优雅椭圆几何轨线
      ctx.save();
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.045)';
      ctx.lineWidth = Math.max(1, minDim * 0.0016);
      const cx = W * 0.5;
      const cy = H * 0.44;
      for (let i = 1; i <= 3; i++) {
        ctx.beginPath();
        ctx.ellipse(cx, cy, W * (0.28 + i * 0.14), H * (0.14 + i * 0.075), -0.18 + Math.sin(t * 0.1 + i) * 0.03, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    } else if (theme.id === 'emerald-board' || theme.id === 'slate-board') {
      // 经典深墨绿 / 静谧石板导图板：大尺度几何轨道弧线
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
      ctx.lineWidth = Math.max(1, minDim * 0.0018);
      const cx = W * 0.52;
      const cy = H * 0.44;
      for (let i = 1; i <= 4; i++) {
        ctx.beginPath();
        ctx.ellipse(
          cx,
          cy,
          W * (0.28 + i * 0.13),
          H * (0.14 + i * 0.075),
          -0.25 + Math.sin(t * 0.12 + i) * 0.04,
          0,
          Math.PI * 2
        );
        ctx.stroke();
      }
      ctx.restore();
    } else if (theme.id === 'cyber') {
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
      const glow = ctx.createLinearGradient(0, horizonY - 40, 0, horizonY + 40);
      glow.addColorStop(0, 'rgba(217,70,239,0)');
      glow.addColorStop(0.5, 'rgba(217,70,239,0.22)');
      glow.addColorStop(1, 'rgba(34,211,238,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(0, horizonY - 40, W, 80);
      ctx.restore();
    } else if (theme.id === 'cosmos') {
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
          const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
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
      ctx.save();
      for (let k = 0; k < 3; k++) {
        const rad = minDim * (0.22 + k * 0.12 + Math.sin(t * 0.4 + k) * 0.02);
        ctx.strokeStyle = `rgba(68, 64, 60, ${0.09 - k * 0.022})`;
        ctx.lineWidth = minDim * 0.004;
        ctx.beginPath();
        ctx.arc(W * 0.72, H * 0.34, rad, 0, Math.PI * 2);
        ctx.stroke();
      }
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
      ctx.save();
      const vig = ctx.createRadialGradient(W / 2, H / 2, minDim * 0.2, W / 2, H / 2, Math.max(W, H) * 0.72);
      vig.addColorStop(0, 'rgba(0,0,0,0)');
      vig.addColorStop(1, 'rgba(0,0,0,0.62)');
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, W, H);
      const barH = Math.round(H * 0.045);
      ctx.fillStyle = 'rgba(0,0,0,0.72)';
      ctx.fillRect(0, 0, W, barH);
      ctx.fillRect(0, H - barH, W, barH);
      ctx.restore();
    } else if (theme.id === 'dopamine') {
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

    /** 定位当前时间对应的动态信息图 Slide 及当前高亮节点索引 */
    locateInfographicState(state, loc) {
      const deck = state.infographicDeck || ns.TEMPLATES.buildInfographicDeck(state.scenes);
      const slides = deck.slides || [];
      if (!slides.length) return { deck, slide: null, slideIdx: 0, activeItemIdx: 0, slideEnter: 1 };

      let foundIdx = 0;
      for (let i = 0; i < slides.length; i++) {
        if (slides[i].sceneIndices.includes(loc.index)) {
          foundIdx = i;
          break;
        }
      }
      const slide = slides[foundIdx];
      let activeItemIdx = 0;
      if (slide.mode === 'intra-scene') {
        activeItemIdx = Math.min(slide.items.length - 1, Math.floor(loc.progress * slide.items.length));
      } else {
        // 找到匹配当前 sceneIdx 及子时隙的卡片
        const matching = [];
        slide.items.forEach((it, idx) => {
          if (it.sceneIdx === loc.index) matching.push(idx);
        });
        if (matching.length > 0) {
          const sub = Math.min(matching.length - 1, Math.floor(loc.progress * matching.length));
          activeItemIdx = matching[sub];
        }
      }

      const isFirstSceneOfSlide = slide.sceneIndices[0] === loc.index;
      const slideEnter = isFirstSceneOfSlide ? easeOutCubic(Math.min(1, loc.localTime / 0.35)) : 1;

      return { deck, slide, slideIdx: foundIdx, activeItemIdx, slideEnter };
    }

    /** 渲染单镜画面背景层（主题 + 可选上传/AI生成图片视频 + 遮罩） */
    _renderSceneVisual(ctx, state, scene, sceneIdx, localProgress, globalTime, W, H) {
      const theme = ns.TEMPLATES.VISUAL_THEMES.find(th => th.id === state.themeId) || ns.TEMPLATES.VISUAL_THEMES[0];
      drawThemeBackground(ctx, theme, W, H, globalTime, sceneIdx);

      // 导图模式下如用户未特意给单镜换图，默认保持干净几何导图板背景；非导图模式正常展示素材/AI图
      if (state.renderMode !== 'infographic' && scene && scene.media && scene.media.el) {
        const drew = drawMediaCover(ctx, scene.media, W, H, localProgress, sceneIdx, state.kenBurns);
        if (drew && state.scrimOpacity > 0) {
          const scrim = ctx.createLinearGradient(0, 0, 0, H);
          const op = state.scrimOpacity / 100;
          scrim.addColorStop(0, `rgba(6, 9, 15, ${op * 0.92})`);
          scrim.addColorStop(0.5, `rgba(6, 9, 15, ${op * 0.50})`);
          scrim.addColorStop(1, `rgba(6, 9, 15, ${Math.min(0.92, op * 1.15)})`);
          ctx.fillStyle = scrim;
          ctx.fillRect(0, 0, W, H);
        }
      }
    }

    /** 渲染完整帧 */
    renderFrame(canvas, state, globalTime, options = {}) {
      const ctx = canvas.getContext('2d');
      const W = canvas.width;
      const H = canvas.height;
      const minDim = Math.min(W, H);
      const scenes = state.scenes || [];
      const theme = ns.TEMPLATES.VISUAL_THEMES.find(th => th.id === state.themeId) || ns.TEMPLATES.VISUAL_THEMES[0];
      const loc = this.locateScene(scenes, globalTime);
      const scene = loc.scene;
      const isInfographic = state.renderMode === 'infographic';
      const hasMedia = !isInfographic && !!(scene && scene.media && scene.media.el);
      const effectiveLight = theme.isLight && !hasMedia;

      ctx.clearRect(0, 0, W, H);

      // 1. 画面背景层 + 转场过渡
      const trans = state.transition || 'fade';
      if (!isInfographic && trans !== 'none' && loc.index > 0 && loc.localTime < TRANSITION_SEC) {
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

      if (isInfographic) {
        // ====== 样片同款：动态信息图 / 思维导图完整排版 ======
        this._renderInfographicOverlay(ctx, state, theme, effectiveLight, loc, globalTime, W, H, minDim, options);
      } else {
        // ====== 潮流背景 / AI分镜生图常规排版 ======
        if (state.showHeadline && (state.headline || state.subheadline)) {
          this._drawHeadline(ctx, state, theme, effectiveLight, W, H, minDim, globalTime, options);
        }
        if (state.showWaveform) {
          this._drawWaveform(ctx, theme, effectiveLight, W, H, minDim, globalTime, state.subtitlePosition);
        }
        if (scene && scene.text) {
          this._drawSubtitle(ctx, state, theme, effectiveLight, scene.text, loc.progress, loc.localTime, W, H, minDim, options);
        }
      }

      // 底部精致全局进度细条（非导图模式显示在最底端）
      if (!isInfographic && loc.totalDuration > 0) {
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

      // 角落品牌水印
      if (state.showWatermark && state.watermarkText) {
        ctx.save();
        const wmFont = Math.round(minDim * 0.025);
        ctx.font = `600 ${wmFont}px "PingFang SC","Microsoft YaHei",sans-serif`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillStyle = effectiveLight ? 'rgba(24,24,27,0.45)' : 'rgba(255,255,255,0.48)';
        ctx.fillText(state.watermarkText, Math.round(minDim * 0.045), Math.round(minDim * 0.036));
        ctx.restore();
      }

      // 预览专用：平台安全区辅助线
      if (options.showSafeGuide) {
        this._drawSafeGuide(ctx, W, H, minDim);
      }
    }

    /* ======================================================================
       样片同款 · 动态信息图 / 思维导图专属渲染管线
       ====================================================================== */
    _renderInfographicOverlay(ctx, state, theme, isLight, loc, globalTime, W, H, minDim, options) {
      const isPortrait = H >= W;
      const info = this.locateInfographicState(state, loc);
      const slide = info.slide;
      const deck = info.deck;

      // 1. 顶部醒目大标题 + 彩虹渐变细分割线
      const headerTopY = isPortrait ? H * 0.115 : H * 0.065;
      const titleSize = Math.round(minDim * (isPortrait ? 0.056 : 0.046));
      const titleText = (state.headline || '核心结构化讲解').trim();

      ctx.save();
      ctx.font = `800 ${titleSize}px "PingFang SC","Microsoft YaHei",sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillStyle = isLight ? '#18181b' : '#ffffff';
      const titleLines = wrapPlainText(ctx, titleText, W * 0.86, 2);
      const titleLineH = titleSize * 1.32;
      titleLines.forEach((line, idx) => {
        ctx.fillText(line, W / 2, headerTopY + idx * titleLineH);
      });

      const dividerY = headerTopY + titleLines.length * titleLineH + minDim * (isPortrait ? 0.042 : 0.025);
      const divH = Math.max(2.5, Math.round(minDim * 0.0042));
      const divGrad = ctx.createLinearGradient(0, dividerY, W, dividerY);
      if (isLight) {
        // 浅色画布采用高级克制的墨灰-松石青-暖金渐变细线
        divGrad.addColorStop(0, 'rgba(15, 118, 110, 0.15)');
        divGrad.addColorStop(0.28, '#0f766e');
        divGrad.addColorStop(0.65, '#14171f');
        divGrad.addColorStop(1, 'rgba(180, 83, 9, 0.35)');
      } else {
        divGrad.addColorStop(0, '#facc15');
        divGrad.addColorStop(0.28, '#fb923c');
        divGrad.addColorStop(0.55, '#f472b6');
        divGrad.addColorStop(0.8, '#22d3ee');
        divGrad.addColorStop(1, '#4ade80');
      }
      ctx.fillStyle = divGrad;
      ctx.fillRect(isLight ? W * 0.08 : 0, dividerY, isLight ? W * 0.84 : W, divH);
      ctx.restore();

      // 2. 中部动态信息图主舞台区域
      const chapterBarY = isPortrait ? H * 0.645 : H * 0.72;
      const stageTop = dividerY + minDim * 0.032;
      const stageH = Math.max(120, chapterBarY - stageTop - minDim * 0.028);

      if (slide) {
        ctx.save();
        const enter = options.staticPreview ? 1 : (0.78 + 0.22 * info.slideEnter);
        ctx.globalAlpha = enter;

        // 信息图分节副标题（浅色模式用高级松石青，深色模式用亮黄）
        const secFont = Math.round(minDim * (isPortrait ? 0.04 : 0.034));
        ctx.font = `800 ${secFont}px "PingFang SC","Microsoft YaHei",sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillStyle = isLight ? (theme.accent || '#0f766e') : '#facc15';
        ctx.fillText(slide.heading || '', W / 2, stageTop);

        const bodyTop = stageTop + secFont * 1.55;
        const bodyH = Math.max(80, stageTop + stageH - bodyTop);
        const bodyX = W * 0.06;
        const bodyW = W * 0.88;

        const layout = slide.layout || 'grid-flow';
        if (layout === 'grid-flow') {
          this._drawInfoGridFlow(ctx, slide.items, info.activeItemIdx, bodyX, bodyTop, bodyW, bodyH, minDim, isLight, globalTime);
        } else if (layout === 'checklist') {
          this._drawInfoChecklist(ctx, slide.items, info.activeItemIdx, bodyX, bodyTop, bodyW, bodyH, minDim, isLight, globalTime);
        } else if (layout === 'steps') {
          this._drawInfoSteps(ctx, slide.items, info.activeItemIdx, bodyX, bodyTop, bodyW, bodyH, minDim, isLight, globalTime);
        } else {
          this._drawInfoMindmap(ctx, slide.heading, slide.items, info.activeItemIdx, bodyX, bodyTop, bodyW, bodyH, minDim, isLight, globalTime);
        }
        ctx.restore();
      }

      // 3. 中下部章节进度条
      this._drawChapterProgressBar(ctx, deck.chapters, globalTime, W, chapterBarY, minDim, isLight);

      // 4. 底部同步字幕（清晰居中在章节条下方，横竖屏均零重叠）
      if (loc.scene && loc.scene.text) {
        const subCenterY = isPortrait ? H * 0.745 : H * 0.86;
        this._drawInfographicSubtitle(ctx, state, theme, loc.scene.text, loc.progress, loc.localTime, W, subCenterY, minDim, isLight, options);
      }

      // 5. 可选微弱声波装饰（竖屏位于底部留白区，横屏自动隐藏避免与双行字幕拥挤）
      if (state.showWaveform && isPortrait) {
        this._drawWaveform(ctx, theme, isLight, W, H, minDim, globalTime, 'bottom');
      }
    }

    /** 版式 1：2×2 流程连线图（对应样片 00:00–00:13） */
    _drawInfoGridFlow(ctx, items, activeIdx, x, y, w, h, minDim, isLight, t) {
      const list = (items || []).slice(0, 4);
      const count = Math.max(1, list.length);
      const cols = count === 1 ? 1 : 2;
      const rows = count <= 2 ? 1 : 2;
      const gapX = w * 0.09;
      const gapY = h * 0.16;
      const cardW = (w - gapX * (cols - 1)) / cols;
      const cardH = Math.min(minDim * 0.24, (h - gapY * (rows - 1)) / rows);
      const totalGridH = rows * cardH + (rows - 1) * gapY;
      const startY = y + (h - totalGridH) / 2;

      const rects = [];
      list.forEach((item, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        const cx = x + col * (cardW + gapX);
        const cy = startY + row * (cardH + gapY);
        rects.push({ x: cx, y: cy, w: cardW, h: cardH });
      });

      // 绘制卡片之间的流程连接箭头线
      ctx.save();
      ctx.strokeStyle = isLight ? 'rgba(15, 118, 110, 0.38)' : 'rgba(250, 204, 21, 0.55)';
      ctx.lineWidth = Math.max(2, minDim * 0.003);
      for (let i = 0; i < rects.length - 1; i++) {
        const a = rects[i];
        const b = rects[i + 1];
        ctx.beginPath();
        if (Math.abs(a.y - b.y) < 5) {
          // 同行水平箭头
          const x1 = a.x + a.w + 6;
          const x2 = b.x - 6;
          const my = a.y + a.h / 2;
          ctx.moveTo(x1, my);
          ctx.lineTo(x2, my);
          ctx.stroke();
          // 箭头
          ctx.beginPath();
          ctx.moveTo(x2 - 8, my - 5);
          ctx.lineTo(x2, my);
          ctx.lineTo(x2 - 8, my + 5);
          ctx.stroke();
        } else {
          // 跨行折线连接
          const sx = a.x + a.w / 2;
          const sy = a.y + a.h + 4;
          const ex = b.x + b.w / 2;
          const ey = b.y - 4;
          const midY = (sy + ey) / 2;
          ctx.moveTo(sx, sy);
          ctx.lineTo(sx, midY);
          ctx.lineTo(ex, midY);
          ctx.lineTo(ex, ey);
          ctx.stroke();
        }
      }
      ctx.restore();

      // 绘制各节点卡片 + 发光金色聚焦框
      list.forEach((item, idx) => {
        const r = rects[idx];
        const isActive = idx === activeIdx;
        const pulse = isActive ? (1 + Math.sin(t * 6) * 0.015) : 1;

        ctx.save();
        ctx.translate(r.x + r.w / 2, r.y + r.h / 2);
        ctx.scale(pulse, pulse);

        const hw = r.w / 2;
        const hh = r.h / 2;
        roundRectPath(ctx, -hw, -hh, r.w, r.h, minDim * 0.022);
        if (isLight) {
          ctx.shadowColor = isActive ? 'rgba(15, 118, 110, 0.14)' : 'rgba(15, 23, 42, 0.06)';
          ctx.shadowBlur = isActive ? 16 : 8;
          ctx.shadowOffsetY = 3;
        }
        ctx.fillStyle = isActive
          ? (isLight ? '#eef7f6' : 'rgba(250, 204, 21, 0.15)')
          : (isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(255, 255, 255, 0.05)');
        ctx.fill();
        ctx.shadowBlur = 0;
        ctx.shadowOffsetY = 0;

        ctx.lineWidth = isActive ? Math.max(2.6, minDim * 0.0042) : Math.max(1, minDim * 0.0018);
        ctx.strokeStyle = isActive
          ? (isLight ? '#0f766e' : '#facc15')
          : (isLight ? 'rgba(15, 23, 42, 0.10)' : 'rgba(255, 255, 255, 0.16)');
        if (isActive && !isLight) {
          ctx.shadowColor = 'rgba(250, 204, 21, 0.55)';
          ctx.shadowBlur = 18;
        }
        ctx.stroke();
        ctx.shadowBlur = 0;

        // 标题与副文案
        const tFs = Math.round(minDim * 0.036);
        const dFs = Math.round(minDim * 0.024);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';

        ctx.font = `800 ${tFs}px "PingFang SC","Microsoft YaHei",sans-serif`;
        ctx.fillStyle = isActive ? (isLight ? '#0f766e' : '#fef08a') : (isLight ? '#14171f' : '#ffffff');
        const hasDesc = !!(item.desc && item.desc !== item.title);
        ctx.fillText(item.title, 0, hasDesc ? -r.h * 0.17 : 0);

        if (hasDesc) {
          ctx.font = `500 ${dFs}px "PingFang SC","Microsoft YaHei",sans-serif`;
          ctx.fillStyle = isLight ? 'rgba(24,24,27,0.72)' : 'rgba(255, 255, 255, 0.78)';
          const dLines = wrapPlainText(ctx, item.desc, r.w * 0.86, 2);
          dLines.forEach((dl, di) => {
            ctx.fillText(dl, 0, r.h * 0.14 + di * (dFs * 1.28));
          });
        }
        ctx.restore();
      });
    }

    /** 版式 2：居中图标清单勾选卡（对应样片 00:14–00:24） */
    _drawInfoChecklist(ctx, items, activeIdx, x, y, w, h, minDim, isLight, t) {
      const list = (items || []).slice(0, 5);
      const count = Math.max(1, list.length);
      const rowH = Math.min(minDim * 0.105, (h * 0.92) / count);
      const gap = Math.min(minDim * 0.022, (h - rowH * count) / Math.max(1, count));
      const totalH = count * rowH + (count - 1) * gap;
      const startY = y + (h - totalH) / 2;
      const itemW = Math.min(w * 0.82, minDim * 0.68);
      const itemX = x + (w - itemW) / 2;
      const badgeColors = ['#facc15', '#34d399', '#fb7185', '#38bdf8', '#a78bfa'];

      list.forEach((item, idx) => {
        const ry = startY + idx * (rowH + gap);
        const isActive = idx === activeIdx;
        const isPassed = idx <= activeIdx;

        ctx.save();
        ctx.globalAlpha = isPassed ? 1 : 0.45;

        roundRectPath(ctx, itemX, ry, itemW, rowH, rowH * 0.28);
        ctx.fillStyle = isActive
          ? (isLight ? '#eef7f6' : 'rgba(250, 204, 21, 0.14)')
          : (isLight ? 'rgba(255, 255, 255, 0.90)' : 'rgba(255, 255, 255, 0.04)');
        ctx.fill();

        if (isActive) {
          ctx.lineWidth = Math.max(2.5, minDim * 0.0042);
          ctx.strokeStyle = isLight ? '#0f766e' : '#facc15';
          if (!isLight) {
            ctx.shadowColor = 'rgba(250, 204, 21, 0.48)';
            ctx.shadowBlur = 14;
          }
          ctx.stroke();
          ctx.shadowBlur = 0;
        } else if (isLight) {
          ctx.lineWidth = Math.max(1, minDim * 0.0016);
          ctx.strokeStyle = 'rgba(15, 23, 42, 0.08)';
          ctx.stroke();
        }

        // 左侧圆章对勾
        const iconR = rowH * 0.28;
        const iconCx = itemX + rowH * 0.55;
        const iconCy = ry + rowH / 2;
        drawVectorBadgeIcon(ctx, 0, iconCx, iconCy, iconR, badgeColors[idx % badgeColors.length]);

        // 右侧文字
        const fs = Math.round(minDim * 0.036);
        ctx.font = `${isActive ? 800 : 700} ${fs}px "PingFang SC","Microsoft YaHei",sans-serif`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = isActive ? (isLight ? '#0f766e' : '#fef08a') : (isLight ? '#14171f' : '#ffffff');
        const label = item.desc && item.desc.length <= 14 ? item.desc : item.title;
        ctx.fillText(label, iconCx + iconR + minDim * 0.028, iconCy + 1);
        ctx.restore();
      });
    }

    /** 版式 3：横向步骤卡片流程（对应样片 00:25–00:42） */
    _drawInfoSteps(ctx, items, activeIdx, x, y, w, h, minDim, isLight, t) {
      const list = (items || []).slice(0, 5);
      const count = Math.max(1, list.length);
      const gap = Math.max(8, w * 0.025);
      const cardW = (w - gap * (count - 1)) / count;
      const cardH = Math.min(h * 0.78, minDim * 0.44);
      const cy = y + (h - cardH) / 2;

      list.forEach((item, idx) => {
        const cx = x + idx * (cardW + gap);
        const isActive = idx === activeIdx;
        const lift = isActive ? -minDim * 0.018 : 0;

        ctx.save();
        roundRectPath(ctx, cx, cy + lift, cardW, cardH, minDim * 0.022);
        ctx.fillStyle = isActive
          ? (isLight ? '#eef7f6' : 'rgba(250, 204, 21, 0.15)')
          : (isLight ? 'rgba(255, 255, 255, 0.92)' : 'rgba(255, 255, 255, 0.06)');
        ctx.fill();

        ctx.lineWidth = isActive ? Math.max(2.6, minDim * 0.0042) : Math.max(1, minDim * 0.0018);
        ctx.strokeStyle = isActive
          ? (isLight ? '#0f766e' : '#facc15')
          : (isLight ? 'rgba(15, 23, 42, 0.10)' : 'rgba(255, 255, 255, 0.18)');
        if (isActive && !isLight) {
          ctx.shadowColor = 'rgba(250, 204, 21, 0.5)';
          ctx.shadowBlur = 16;
        }
        ctx.stroke();
        ctx.shadowBlur = 0;

        // 卡片标题
        const tFs = Math.round(Math.min(minDim * 0.032, cardW * 0.22));
        const dFs = Math.round(Math.min(minDim * 0.022, cardW * 0.16));
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.font = `800 ${tFs}px "PingFang SC","Microsoft YaHei",sans-serif`;
        ctx.fillStyle = isActive ? (isLight ? '#0f766e' : '#fef08a') : (isLight ? '#14171f' : '#ffffff');
        const tLines = wrapPlainText(ctx, item.title, cardW * 0.84, 2);
        const titleStartY = cy + lift + cardH * 0.16;
        tLines.forEach((tl, ti) => {
          ctx.fillText(tl, cx + cardW / 2, titleStartY + ti * (tFs * 1.25));
        });

        // 卡片说明
        const desc = item.desc && item.desc !== item.title ? item.desc : '';
        if (desc) {
          ctx.font = `500 ${dFs}px "PingFang SC","Microsoft YaHei",sans-serif`;
          ctx.fillStyle = isLight ? 'rgba(20, 23, 31, 0.65)' : 'rgba(255, 255, 255, 0.78)';
          const dLines = wrapPlainText(ctx, desc, cardW * 0.84, 3);
          const descY = titleStartY + tLines.length * (tFs * 1.25) + cardH * 0.07;
          dLines.forEach((dl, di) => {
            ctx.fillText(dl, cx + cardW / 2, descY + di * (dFs * 1.3));
          });
        }

        // 底部小点进度装饰
        const dotR = Math.max(2, minDim * 0.004);
        const dotY = cy + lift + cardH - cardH * 0.1;
        for (let d = 0; d < count; d++) {
          const dx = cx + cardW / 2 + (d - (count - 1) / 2) * (dotR * 3.2);
          ctx.fillStyle = d === idx
            ? (isLight ? '#0f766e' : '#facc15')
            : (isLight ? 'rgba(15, 23, 42, 0.14)' : 'rgba(255,255,255,0.22)');
          ctx.beginPath();
          ctx.arc(dx, dotY, dotR, 0, Math.PI * 2);
          ctx.fill();
        }

        // 卡片间向右小箭头
        if (idx < count - 1) {
          ctx.fillStyle = isLight ? 'rgba(15, 118, 110, 0.45)' : 'rgba(250, 204, 21, 0.55)';
          const ax = cx + cardW + gap / 2;
          const ay = cy + cardH / 2;
          ctx.beginPath();
          ctx.moveTo(ax - 3, ay - 5);
          ctx.lineTo(ax + 4, ay);
          ctx.lineTo(ax - 3, ay + 5);
          ctx.closePath();
          ctx.fill();
        }
        ctx.restore();
      });
    }

    /** 版式 4：中心发散思维导图（对应样片 00:43–00:55） */
    _drawInfoMindmap(ctx, heading, items, activeIdx, x, y, w, h, minDim, isLight, t) {
      const list = (items || []).slice(0, 4);
      const count = Math.max(1, list.length);
      const hubR = Math.min(w * 0.16, h * 0.25, minDim * 0.145);
      const hubX = x + hubR + w * 0.03;
      const hubY = y + h / 2;

      const rightX = hubX + hubR + w * 0.12;
      const rightW = Math.max(120, x + w - rightX);
      const rowH = Math.min(minDim * 0.12, (h * 0.92) / count);
      const gap = Math.min(minDim * 0.025, (h - rowH * count) / Math.max(1, count));
      const totalH = count * rowH + (count - 1) * gap;
      const startY = y + (h - totalH) / 2;
      const badgeColors = ['#facc15', '#34d399', '#fb7185', '#38bdf8'];

      // 1. 弯曲发散连线
      list.forEach((item, idx) => {
        const targetY = startY + idx * (rowH + gap) + rowH / 2;
        const isActive = idx === activeIdx;
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(hubX + hubR, hubY);
        const ctrlX = (hubX + hubR + rightX) / 2;
        ctx.bezierCurveTo(ctrlX, hubY, ctrlX, targetY, rightX - 6, targetY);
        ctx.strokeStyle = isActive
          ? (isLight ? '#0f766e' : '#facc15')
          : (isLight ? 'rgba(15, 23, 42, 0.14)' : 'rgba(255, 255, 255, 0.22)');
        ctx.lineWidth = isActive ? Math.max(3, minDim * 0.0045) : Math.max(1.5, minDim * 0.0022);
        ctx.stroke();
        ctx.restore();
      });

      // 2. 左侧中心圆 Hub
      ctx.save();
      ctx.beginPath();
      ctx.arc(hubX, hubY, hubR, 0, Math.PI * 2);
      ctx.fillStyle = isLight ? '#eef7f6' : 'rgba(250, 204, 21, 0.14)';
      ctx.fill();
      ctx.lineWidth = Math.max(2.6, minDim * 0.0042);
      ctx.strokeStyle = isLight ? '#0f766e' : '#facc15';
      if (!isLight) {
        ctx.shadowColor = 'rgba(250, 204, 21, 0.45)';
        ctx.shadowBlur = 18;
      }
      ctx.stroke();
      ctx.shadowBlur = 0;

      const hubFs = Math.round(minDim * 0.032);
      ctx.font = `800 ${hubFs}px "PingFang SC","Microsoft YaHei",sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = isLight ? '#0f766e' : '#fef08a';
      const hLines = wrapPlainText(ctx, heading || '核心亮点', hubR * 1.65, 2);
      hLines.forEach((hl, hi) => {
        const ly = hubY + (hi - (hLines.length - 1) / 2) * (hubFs * 1.25);
        ctx.fillText(hl, hubX, ly);
      });
      ctx.restore();

      // 3. 右侧分支卡片行
      list.forEach((item, idx) => {
        const ry = startY + idx * (rowH + gap);
        const isActive = idx === activeIdx;

        ctx.save();
        roundRectPath(ctx, rightX, ry, rightW, rowH, rowH * 0.26);
        ctx.fillStyle = isActive
          ? (isLight ? '#eef7f6' : 'rgba(250, 204, 21, 0.15)')
          : (isLight ? 'rgba(255, 255, 255, 0.90)' : 'rgba(255, 255, 255, 0.05)');
        ctx.fill();

        if (isActive) {
          ctx.lineWidth = Math.max(2.5, minDim * 0.0042);
          ctx.strokeStyle = isLight ? '#0f766e' : '#facc15';
          if (!isLight) {
            ctx.shadowColor = 'rgba(250, 204, 21, 0.48)';
            ctx.shadowBlur = 14;
          }
          ctx.stroke();
          ctx.shadowBlur = 0;
        } else if (isLight) {
          ctx.lineWidth = Math.max(1, minDim * 0.0016);
          ctx.strokeStyle = 'rgba(15, 23, 42, 0.08)';
          ctx.stroke();
        }

        const iconR = rowH * 0.31;
        const iconCx = rightX + iconR + rowH * 0.22;
        const iconCy = ry + rowH / 2;
        drawVectorBadgeIcon(ctx, idx + 1, iconCx, iconCy, iconR, badgeColors[idx % badgeColors.length]);

        const textX = iconCx + iconR + minDim * 0.025;
        const textMaxW = rightX + rightW - textX - 10;
        const tFs = Math.round(minDim * 0.032);
        const dFs = Math.round(minDim * 0.022);
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.font = `800 ${tFs}px "PingFang SC","Microsoft YaHei",sans-serif`;
        ctx.fillStyle = isActive ? (isLight ? '#0f766e' : '#fef08a') : (isLight ? '#14171f' : '#ffffff');

        const hasDesc = !!(item.desc && item.desc !== item.title);
        ctx.fillText(item.title, textX, hasDesc ? ry + rowH * 0.34 : iconCy);
        if (hasDesc) {
          ctx.font = `500 ${dFs}px "PingFang SC","Microsoft YaHei",sans-serif`;
          ctx.fillStyle = isLight ? 'rgba(24,24,27,0.68)' : 'rgba(255, 255, 255, 0.76)';
          const dLine = wrapPlainText(ctx, item.desc, textMaxW, 1)[0] || '';
          ctx.fillText(dLine, textX, ry + rowH * 0.7);
        }
        ctx.restore();
      });
    }

    /** 样片同款：章节分段进度条 */
    _drawChapterProgressBar(ctx, chapters, globalTime, W, y, minDim, isLight) {
      const list = chapters && chapters.length ? chapters : [{ label: '核心讲解', startSec: 0, endSec: 1 }];
      const count = list.length;
      const gap = Math.max(6, W * 0.012);
      const segW = (W - gap * (count - 1)) / count;
      const barH = Math.max(28, Math.round(minDim * 0.052));
      const fs = Math.round(minDim * 0.024);

      ctx.save();
      list.forEach((ch, idx) => {
        const sx = idx * (segW + gap);
        const dur = Math.max(0.1, ch.endSec - ch.startSec);
        const prog = Math.max(0, Math.min(1, (globalTime - ch.startSec) / dur));
        const isCurrent = globalTime >= ch.startSec && globalTime <= ch.endSec + 0.02;

        // 章节背景条
        ctx.fillStyle = isLight ? 'rgba(15, 23, 42, 0.06)' : 'rgba(255, 255, 255, 0.08)';
        ctx.fillRect(sx, y, segW, barH);

        // 进度填充
        if (prog > 0) {
          ctx.fillStyle = isLight ? 'rgba(15, 118, 110, 0.14)' : 'rgba(250, 204, 21, 0.26)';
          ctx.fillRect(sx, y, segW * prog, barH);
          // 顶部高亮细进度线
          ctx.fillStyle = isLight ? '#0f766e' : '#facc15';
          ctx.fillRect(sx, y, segW * prog, Math.max(3, barH * 0.1));
        }

        ctx.font = `${isCurrent ? 700 : 600} ${fs}px "PingFang SC","Microsoft YaHei",sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = isCurrent
          ? (isLight ? '#0f766e' : '#fef08a')
          : (isLight ? 'rgba(20, 23, 31, 0.56)' : 'rgba(255, 255, 255, 0.65)');
        ctx.fillText(ch.label, sx + segW / 2, y + barH / 2 + 1);
      });
      ctx.restore();
    }

    /** 导图模式底部清晰同步字幕 */
    _drawInfographicSubtitle(ctx, state, theme, rawText, sceneProgress, localTime, W, centerY, minDim, isLight, options) {
      ctx.save();
      const scalePct = (state.fontSizePct || 100) / 100;
      const basePx = Math.round(minDim * 0.044 * scalePct);
      const boldPx = Math.round(basePx * 1.06);
      const baseFont = `700 ${basePx}px "PingFang SC","Microsoft YaHei",sans-serif`;
      const boldFont = `800 ${boldPx}px "PingFang SC","Microsoft YaHei",sans-serif`;

      const segments = parseRichSegments(rawText);
      const lines = wrapRichText(ctx, segments, W * 0.86, baseFont, boldFont);
      const lineH = basePx * 1.42;
      const startY = centerY - (lines.length * lineH) / 2;

      ctx.textBaseline = 'middle';
      ctx.textAlign = 'left';

      lines.slice(0, 3).forEach((line, lIdx) => {
        let lineW = 0;
        const measured = line.map(ch => {
          ctx.font = ch.highlight ? boldFont : baseFont;
          const w = ctx.measureText(ch.token).width;
          lineW += w;
          return { ...ch, w };
        });
        let cx = (W - lineW) / 2;
        const y = startY + lIdx * lineH + lineH / 2;

        measured.forEach(ch => {
          ctx.font = ch.highlight ? boldFont : baseFont;
          if (!isLight) {
            ctx.lineJoin = 'round';
            ctx.lineWidth = Math.max(2.5, basePx * 0.11);
            ctx.strokeStyle = 'rgba(0,0,0,0.65)';
            ctx.strokeText(ch.token, cx, y);
          }
          ctx.fillStyle = ch.highlight
            ? (isLight ? (theme && theme.highlight ? theme.highlight : '#0f766e') : (theme && theme.highlight ? theme.highlight : '#fde047'))
            : (isLight ? '#14171f' : '#ffffff');
          ctx.fillText(ch.token, cx, y);
          cx += ch.w;
        });
      });
      ctx.restore();
    }

    _drawHeadline(ctx, state, theme, effectiveLight, W, H, minDim, t, options = {}) {
      ctx.save();
      const isPortrait = H > W;
      const topY = isPortrait ? H * 0.105 : H * 0.085;
      const enter = options.staticPreview ? 1 : (0.72 + 0.28 * easeOutCubic(Math.min(1, t / 0.45)));
      ctx.globalAlpha = enter;
      ctx.translate(0, (1 - enter) * -minDim * 0.015);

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
      const maxH = minDim * 0.048;
      const startX = (W - totalW) / 2;
      const centerY = subPos === 'bottom' ? H * 0.915 : H * 0.885;

      for (let i = 0; i < bars; i++) {
        const norm = Math.abs(i - (bars - 1) / 2) / ((bars - 1) / 2);
        const env = 1 - norm * 0.65;
        const wave = (Math.sin(t * 7.5 + i * 0.65) + Math.cos(t * 4.3 - i * 0.42) + 2) / 4;
        const bh = Math.max(barW, maxH * (0.18 + wave * 0.82) * env);
        const x = startX + i * (barW + gap);
        ctx.fillStyle = effectiveLight
          ? `rgba(5, 150, 105, ${0.28 + wave * 0.35})`
          : theme.accent;
        ctx.globalAlpha = effectiveLight ? 0.65 : (0.42 + wave * 0.42);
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

      let centerY;
      if (state.subtitlePosition === 'top') {
        centerY = H * (state.showHeadline ? 0.34 : 0.22);
      } else if (state.subtitlePosition === 'center') {
        centerY = H * 0.54;
      } else {
        centerY = H * (isPortrait ? 0.72 : 0.74);
      }

      const anim = options.staticPreview ? 1 : (0.7 + 0.3 * easeOutCubic(Math.min(1, localTime / 0.25)));
      const yOffset = (1 - anim) * minDim * 0.02;
      ctx.globalAlpha = anim;

      const startY = centerY - blockH / 2 + yOffset;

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

    async exportVideo(state, audioEngine, options = {}) {
      const { onProgress, signal, browserAudioMode = 'local-neural', preUnlockedAudioCtx = null } = options;

      const ratioObj = ns.TEMPLATES.ASPECT_RATIOS.find(r => r.id === state.ratio) || ns.TEMPLATES.ASPECT_RATIOS[0];
      const [W, H] = ratioObj.dims[state.quality] || ratioObj.dims[720];
      const fps = state.fps || 30;
      const scenes = state.scenes.map(s => ({ ...s }));
      if (!scenes.length) throw new Error('请先输入至少一条分镜文案');

      const report = (pct, msg) => {
        if (onProgress) onProgress(Math.round(pct), msg);
      };

      const sceneVoiceBuffers = [];
      let hasVoiceAudio = false;
      const useCloudTts = state.ttsMode === 'cloud' || state.ttsMode === 'cloud-proxy';
      const useLocalNeural =
        state.ttsMode === 'local-neural' ||
        (state.ttsMode === 'browser' && browserAudioMode === 'local-neural');

      if (useLocalNeural) {
        const profile = ns.TEMPLATES.VOICE_PROFILES.find(v => v.id === state.voiceId) || ns.TEMPLATES.VOICE_PROFILES[0];
        await audioEngine.loadLocalNeuralTTS((dlPct, dlMsg) => {
          report((dlPct / 100) * 16, dlMsg);
        });
        for (let i = 0; i < scenes.length; i++) {
          if (signal && signal.aborted) throw new Error('ABORTED');
          report(16 + (i / scenes.length) * 16, `正在合成离线中文配音 (${i + 1}/${scenes.length})...`);
          const buf = await audioEngine.synthesizeLocalNeuralTTS(
            scenes[i].text,
            profile,
            state.voiceRate,
            null,
            state.voicePitch
          );
          sceneVoiceBuffers.push(buf);
          if (buf && buf.duration) {
            hasVoiceAudio = true;
            scenes[i].duration = Math.max(2.0, Math.round((buf.duration + 0.45) * 10) / 10);
          }
        }
      } else if (useCloudTts) {
        const profile = ns.TEMPLATES.VOICE_PROFILES.find(v => v.id === state.voiceId) || ns.TEMPLATES.VOICE_PROFILES[0];
        for (let i = 0; i < scenes.length; i++) {
          if (signal && signal.aborted) throw new Error('ABORTED');
          report((i / scenes.length) * 28, `正在合成真人感 AI 配音 (${i + 1}/${scenes.length})...`);
          const buf = state.ttsMode === 'cloud-proxy'
            ? await audioEngine.synthesizeCloudProxyTTS(scenes[i].text, profile, state.voiceRate)
            : await audioEngine.synthesizeCloudTTS(scenes[i].text, profile, state.voiceRate, state.apiConfig);
          sceneVoiceBuffers.push(buf);
          if (buf && buf.duration) {
            hasVoiceAudio = true;
            scenes[i].duration = Math.max(2.0, Math.round((buf.duration + 0.45) * 10) / 10);
          }
        }
      } else if (state.ttsMode === 'custom' && audioEngine.customVoiceBuffer) {
        hasVoiceAudio = true;
      }

      let totalDuration = 0;
      const sceneStarts = [];
      scenes.forEach(s => {
        sceneStarts.push(totalDuration);
        totalDuration += Math.max(0.5, Number(s.duration) || 3);
      });

      let tabCaptureStream = null;
      if (state.ttsMode === 'browser' && browserAudioMode === 'capture-tab') {
        if (navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) {
          report(15, '请在浏览器弹窗选择当前标签页并勾选「共享标签页音频」...');
          try {
            tabCaptureStream = await navigator.mediaDevices.getDisplayMedia({
              video: true,
              audio: true,
              preferCurrentTab: true
            });
            tabCaptureStream.getVideoTracks().forEach(t => t.stop());
            if (tabCaptureStream.getAudioTracks().length > 0) hasVoiceAudio = true;
          } catch (err) {
            tabCaptureStream = null;
          }
        }
      }

      if (signal && signal.aborted) {
        if (tabCaptureStream) tabCaptureStream.getTracks().forEach(t => t.stop());
        throw new Error('ABORTED');
      }

      const renderBasePct = (useLocalNeural || useCloudTts) ? 32 : 20;
      report(renderBasePct, `正在初始化 ${W}×${H} ${fps}fps 渲染与混音管线...`);
      const exportCanvas = document.createElement('canvas');
      exportCanvas.width = W;
      exportCanvas.height = H;

      const AC = window.AudioContext || window.webkitAudioContext;
      const exportAudioCtx = (preUnlockedAudioCtx && preUnlockedAudioCtx.state !== 'closed')
        ? preUnlockedAudioCtx
        : new AC();
      if (exportAudioCtx.state === 'suspended') {
        try { await exportAudioCtx.resume(); } catch (e) { /* ignore */ }
      }
      const destNode = exportAudioCtx.createMediaStreamDestination();

      // 辅助：把任意 AudioBuffer 拷贝到当前 exportAudioCtx，彻底避免移动端跨上下文静音
      const cloneToExportCtx = srcBuf => {
        if (!srcBuf) return null;
        const cloned = exportAudioCtx.createBuffer(srcBuf.numberOfChannels, srcBuf.length, srcBuf.sampleRate);
        for (let ch = 0; ch < srcBuf.numberOfChannels; ch++) {
          cloned.copyToChannel(srcBuf.getChannelData(ch), ch);
        }
        return cloned;
      };

      const silentOsc = exportAudioCtx.createOscillator();
      const silentGain = exportAudioCtx.createGain();
      silentGain.gain.value = 0.00001;
      silentOsc.connect(silentGain);
      silentGain.connect(destNode);
      silentOsc.start();

      // 人声动态压缩器，防止爆音同时让人声始终清晰突出
      const voiceComp = exportAudioCtx.createDynamicsCompressor();
      voiceComp.threshold.value = -14;
      voiceComp.knee.value = 12;
      voiceComp.ratio.value = 4;
      voiceComp.connect(destNode);

      const startAudioTime = exportAudioCtx.currentTime + 0.12;

      const bgmScheduleDur = tabCaptureStream ? totalDuration + 10 : totalDuration;
      const bgmHandle = audioEngine.scheduleBGM(
        exportAudioCtx,
        destNode,
        state.bgmId,
        startAudioTime,
        bgmScheduleDur,
        state.bgmVolume / 100,
        state.bgmDucking,
        hasVoiceAudio
      );

      const voiceNodes = [];
      let bakedVoiceCount = 0;
      if (useLocalNeural || useCloudTts) {
        sceneVoiceBuffers.forEach((buf, idx) => {
          const safeBuf = cloneToExportCtx(buf);
          if (!safeBuf) return;
          const src = exportAudioCtx.createBufferSource();
          const gain = exportAudioCtx.createGain();
          src.buffer = safeBuf;
          gain.gain.value = ((state.voiceVolume || 100) / 100) * 1.25;
          src.connect(gain);
          gain.connect(voiceComp);
          src.start(startAudioTime + sceneStarts[idx]);
          voiceNodes.push(src);
          bakedVoiceCount++;
        });
      } else if (state.ttsMode === 'custom' && audioEngine.customVoiceBuffer) {
        const safeBuf = cloneToExportCtx(audioEngine.customVoiceBuffer);
        if (safeBuf) {
          const src = exportAudioCtx.createBufferSource();
          const gain = exportAudioCtx.createGain();
          src.buffer = safeBuf;
          gain.gain.value = ((state.voiceVolume || 100) / 100) * 1.2;
          src.connect(gain);
          gain.connect(voiceComp);
          src.start(startAudioTime);
          voiceNodes.push(src);
          bakedVoiceCount = 1;
        }
      } else if (tabCaptureStream && tabCaptureStream.getAudioTracks().length > 0) {
        const tabSource = exportAudioCtx.createMediaStreamSource(tabCaptureStream);
        tabSource.connect(destNode);
        bakedVoiceCount = 1;
      }

      const mediaVideos = [];
      scenes.forEach(sc => {
        if (sc.media && sc.media.type === 'video' && sc.media.el) {
          sc.media.el.muted = true;
          sc.media.el.currentTime = 0;
          sc.media.el.play().catch(() => {});
          mediaVideos.push(sc.media.el);
        }
      });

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

      // 重新用校准后的真实语音时长构建导图时间轴，保证章节进度条与配音严丝合缝
      const renderState = {
        ...state,
        scenes,
        infographicDeck: ns.TEMPLATES.buildInfographicDeck(scenes, state.infographicOverrides)
      };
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
          if (tabCaptureStream) tabCaptureStream.getTracks().forEach(t => t.stop());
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
            sizeBytes: blob.size,
            hasVoiceTrack: bakedVoiceCount > 0,
            bakedVoiceCount
          });
        };

        this.renderFrame(exportCanvas, renderState, 0, { showSafeGuide: false });
        recorder.start(200);
        let virtualElapsed = 0;
        let lastFrameWall = performance.now();

        const step = () => {
          if (finished) return;
          const nowWall = performance.now();
          const dt = Math.min(0.1, Math.max(0, (nowWall - lastFrameWall) / 1000));
          lastFrameWall = nowWall;

          let nextElapsed = virtualElapsed + dt;

          // 捕获系统人声导出模式：等当前分镜语音完全念完 + 0.25s 换气留白后再切镜/结束，彻底防止吞字
          if (tabCaptureStream && state.ttsMode === 'browser' && (state.voiceVolume || 100) > 0) {
            const curLoc = this.locateScene(scenes, virtualElapsed);
            if (curLoc.index !== lastSpokenIdx && virtualElapsed < totalDuration) {
              lastSpokenIdx = curLoc.index;
              audioEngine.speakBrowser(scenes[curLoc.index].text, profile, {
                rate: state.voiceRate,
                pitch: state.voicePitch,
                volume: (state.voiceVolume || 100) / 100,
                sysVoiceOverride: state.sysVoiceOverride,
                forceCancel: false
              });
            }

            const curEnd = sceneStarts[curLoc.index] + Math.max(0.5, Number(scenes[curLoc.index].duration) || 3);
            if (nextElapsed >= curEnd - 0.04 && audioEngine.isBrowserSpeechHolding(260)) {
              nextElapsed = Math.min(virtualElapsed, curEnd - 0.04);
            }
          }

          virtualElapsed = nextElapsed;

          if (virtualElapsed >= totalDuration) {
            this.renderFrame(exportCanvas, renderState, totalDuration, { showSafeGuide: false });
            report(98, '正在封装高清视频文件...');
            setTimeout(() => {
              if (recorder.state !== 'inactive') recorder.stop();
            }, 180);
            return;
          }

          this.renderFrame(exportCanvas, renderState, virtualElapsed, { showSafeGuide: false });
          const pct = renderBasePct + (virtualElapsed / totalDuration) * (96 - renderBasePct);
          report(pct, `正在逐帧渲染 ${W}×${H} 成片 (${virtualElapsed.toFixed(1)}s / ${totalDuration.toFixed(1)}s)...`);
          rafId = requestAnimationFrame(step);
        };

        rafId = requestAnimationFrame(step);
      });
    }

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

    /** 将指定时间帧渲染为真实高清 PNG DataURL（用于一键导出视频封面图） */
    exportCoverPNG(state, globalTime = 0) {
      const ratioObj = ns.TEMPLATES.ASPECT_RATIOS.find(r => r.id === state.ratio) || ns.TEMPLATES.ASPECT_RATIOS[0];
      const [W, H] = ratioObj.dims[state.quality] || ratioObj.dims[720];
      const off = document.createElement('canvas');
      off.width = W;
      off.height = H;
      this.renderFrame(off, state, globalTime, { showSafeGuide: false, staticPreview: true });
      return off.toDataURL('image/png');
    }
  }

  ns.VideoRenderer = VideoRenderer;
})(window.MCP);
