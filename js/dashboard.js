/* ==========================================================================
   絮帧 · 实时数据可视化指挥大屏渲染与交互引擎（零外部依赖高清 Canvas）
   所有数据均来自 Supabase xuzhen-analytics Edge Function 真实实时聚合
   ========================================================================== */

(function (ns) {
  'use strict';

  const cloud = ns.Cloud;
  const telemetry = ns.Telemetry;
  const $ = id => document.getElementById(id);

  const POLL_INTERVAL_SEC = 10;
  let countdown = POLL_INTERVAL_SEC;
  let autoPoll = true;
  let tickTimer = null;
  let radarAngle = 0;
  let radarRaf = null;
  let lastData = null;
  let lastSeenLogId = 0;
  let nextResetIso = '';
  let streamFilter = 'all';
  let streamQuery = '';
  const displayedNumbers = {};

  const EVENT_LABELS = {
    visit: '访问',
    login: '登录',
    register: '注册',
    ai_image: 'AI生图',
    ai_tts: 'AI配音',
    ai_script: 'AI写稿',
    export: '导出成片'
  };

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatBjTime(iso, withDate = false) {
    const ms = Date.parse(iso || '');
    if (!Number.isFinite(ms)) return '--:--:--';
    const d = new Date(ms + 8 * 3600 * 1000);
    const pad = n => String(n).padStart(2, '0');
    const t = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
    if (!withDate) return t;
    return `${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${t}`;
  }

  function formatDurationShort(firstIso) {
    const start = Date.parse(firstIso || '');
    if (!Number.isFinite(start)) return '刚刚';
    const sec = Math.max(0, Math.floor((Date.now() - start) / 1000));
    if (sec < 60) return `${sec}s`;
    if (sec < 3600) return `${Math.floor(sec / 60)}m`;
    return `${Math.floor(sec / 3600)}h`;
  }

  function animateNumber(elId, target) {
    const el = $(elId);
    if (!el) return;
    const to = Number(target) || 0;
    const from = displayedNumbers[elId] ?? 0;
    if (from === to) {
      el.textContent = to.toLocaleString('zh-CN');
      return;
    }
    const start = performance.now();
    const dur = 520;
    const step = now => {
      const p = Math.min(1, (now - start) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      const val = Math.round(from + (to - from) * eased);
      el.textContent = val.toLocaleString('zh-CN');
      if (p < 1) requestAnimationFrame(step);
      else displayedNumbers[elId] = to;
    };
    requestAnimationFrame(step);
  }

  function updateClock() {
    const d = new Date(Date.now() + 8 * 3600 * 1000);
    const pad = n => String(n).padStart(2, '0');
    $('cmd-clock').textContent = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
    $('cmd-date').textContent = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
    updateResetCountdown();
  }

  function updateResetCountdown() {
    const el = $('quota-reset-countdown');
    if (!el || !nextResetIso) return;
    const ms = Date.parse(nextResetIso) - Date.now();
    if (!Number.isFinite(ms) || ms <= 0) {
      el.textContent = '即将重置';
      return;
    }
    const totalSec = Math.floor(ms / 1000);
    const hh = String(Math.floor(totalSec / 3600)).padStart(2, '0');
    const mm = String(Math.floor((totalSec % 3600) / 60)).padStart(2, '0');
    const ss = String(totalSec % 60).padStart(2, '0');
    el.textContent = `重置 ${hh}:${mm}:${ss}`;
  }

  function showAlert(msg) {
    const box = $('dash-alert');
    if (!msg) {
      box.classList.add('hidden');
      box.textContent = '';
    } else {
      box.textContent = msg;
      box.classList.remove('hidden');
    }
  }

  function showGate(errMsg) {
    $('dash-main').classList.add('hidden');
    $('dash-auth-gate').classList.remove('hidden');
    const errEl = $('dash-login-error');
    if (errMsg) {
      errEl.textContent = errMsg;
      errEl.classList.remove('hidden');
    } else {
      errEl.classList.add('hidden');
    }
  }

  function showDashboard() {
    $('dash-auth-gate').classList.add('hidden');
    $('dash-main').classList.remove('hidden');
  }

  /* ========================================================================
     Canvas 工具：高清 DPR 自适应缩放
     ======================================================================== */
  function setupCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(120, Math.round(rect.width));
    const h = Math.max(100, Math.round(rect.height));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx, w, h };
  }

  /* ========================================================================
     板块 A：24 小时实时双曲线图（发光青/紫曲线 + Hover 十字准星）
     ======================================================================== */
  let hourlyHoverIdx = -1;
  function drawHourlyChart(hourly) {
    const canvas = $('chart-hourly');
    if (!canvas || !hourly) return;
    const { ctx, w, h } = setupCanvas(canvas);
    const pad = { top: 20, right: 16, bottom: 26, left: 34 };
    const cw = w - pad.left - pad.right;
    const ch = h - pad.top - pad.bottom;

    const visits = hourly.visits || [];
    const events = hourly.events || [];
    const labels = hourly.labels || [];
    const maxVal = Math.max(4, ...visits, ...events);
    const niceMax = Math.ceil(maxVal * 1.2);

    // 水平参考网格线
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    const steps = 4;
    for (let i = 0; i <= steps; i++) {
      const y = pad.top + ch - (i / steps) * ch;
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.10)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + cw, y);
      ctx.stroke();

      ctx.fillStyle = '#5d7392';
      ctx.fillText(String(Math.round((niceMax * i) / steps)), pad.left - 6, y);
    }

    // X 轴标签
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i < 24; i += 4) {
      const x = pad.left + (i / 23) * cw;
      ctx.fillStyle = '#6f85a6';
      ctx.fillText(labels[i] ? labels[i].slice(0, 2) + 'h' : `${i}h`, x, pad.top + ch + 8);
    }

    const drawSeries = (arr, stroke, fillTop, fillBot) => {
      if (!arr.length) return;
      const pts = arr.map((v, i) => ({
        x: pad.left + (i / 23) * cw,
        y: pad.top + ch - (v / niceMax) * ch
      }));

      // 渐变填充
      const grad = ctx.createLinearGradient(0, pad.top, 0, pad.top + ch);
      grad.addColorStop(0, fillTop);
      grad.addColorStop(1, fillBot);
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pad.top + ch);
      ctx.lineTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        const prev = pts[i - 1];
        const cur = pts[i];
        const cx = (prev.x + cur.x) / 2;
        ctx.bezierCurveTo(cx, prev.y, cx, cur.y, cur.x, cur.y);
      }
      ctx.lineTo(pts[pts.length - 1].x, pad.top + ch);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      // 发光主线条
      ctx.save();
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 2.2;
      ctx.shadowColor = stroke;
      ctx.shadowBlur = 8;
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) {
        const prev = pts[i - 1];
        const cur = pts[i];
        const cx = (prev.x + cur.x) / 2;
        ctx.bezierCurveTo(cx, prev.y, cx, cur.y, cur.x, cur.y);
      }
      ctx.stroke();
      ctx.restore();
      return pts;
    };

    const evPts = drawSeries(events, '#7c8cff', 'rgba(124,140,255,0.20)', 'rgba(124,140,255,0)');
    const pvPts = drawSeries(visits, '#00f0ff', 'rgba(0,240,255,0.28)', 'rgba(0,240,255,0)');

    if (hourlyHoverIdx >= 0 && hourlyHoverIdx < 24 && pvPts && evPts) {
      const hx = pvPts[hourlyHoverIdx].x;
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.45)';
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(hx, pad.top);
      ctx.lineTo(hx, pad.top + ch);
      ctx.stroke();
      ctx.setLineDash([]);

      [pvPts[hourlyHoverIdx], evPts[hourlyHoverIdx]].forEach((p, idx) => {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 4.2, 0, Math.PI * 2);
        ctx.fillStyle = idx === 0 ? '#00f0ff' : '#7c8cff';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#040814';
        ctx.stroke();
      });
    }
  }

  /* ========================================================================
     板块 B：实时在线扫描雷达动画
     ======================================================================== */
  function startRadarLoop() {
    if (radarRaf) cancelAnimationFrame(radarRaf);
    const canvas = $('chart-radar');
    if (!canvas) return;

    const frame = () => {
      const size = 170;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== size * dpr || canvas.height !== size * dpr) {
        canvas.width = size * dpr;
        canvas.height = size * dpr;
      }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, size, size);

      const cx = size / 2;
      const cy = size / 2;
      const R = size / 2 - 8;

      // 同心圆
      [0.33, 0.66, 1].forEach(k => {
        ctx.beginPath();
        ctx.arc(cx, cy, R * k, 0, Math.PI * 2);
        ctx.strokeStyle = k === 1 ? 'rgba(0, 240, 255, 0.36)' : 'rgba(0, 240, 255, 0.14)';
        ctx.lineWidth = 1;
        ctx.stroke();
      });

      // 十字坐标线
      ctx.strokeStyle = 'rgba(0, 240, 255, 0.12)';
      ctx.beginPath();
      ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy);
      ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R);
      ctx.stroke();

      // 扇形旋转扫描光束
      radarAngle = (radarAngle + 0.024) % (Math.PI * 2);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(radarAngle);
      const sweepGrad = ctx.createRadialGradient(0, 0, 2, 0, 0, R);
      sweepGrad.addColorStop(0, 'rgba(0, 255, 163, 0.04)');
      sweepGrad.addColorStop(1, 'rgba(0, 240, 255, 0.34)');
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, R, -0.58, 0);
      ctx.closePath();
      ctx.fillStyle = sweepGrad;
      ctx.fill();

      ctx.strokeStyle = '#00ffa3';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(R, 0);
      ctx.stroke();
      ctx.restore();

      // 绘制当前在线会话节点脉冲点
      const sessions = (lastData && lastData.onlineSessions) || [];
      sessions.slice(0, 20).forEach((s, i) => {
        const seed = (s.session_id || String(i)).split('').reduce((a, c) => a + c.charCodeAt(0), 0);
        const angle = ((seed * 47) % 360) * (Math.PI / 180);
        const dist = R * (0.24 + ((seed % 64) / 100));
        const px = cx + Math.cos(angle) * dist;
        const py = cy + Math.sin(angle) * dist;
        const pulse = (Math.sin(performance.now() * 0.006 + i) + 1) / 2;

        ctx.beginPath();
        ctx.arc(px, py, 3.2 + pulse * 4.5, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(0, 255, 163, ${0.18 + (1 - pulse) * 0.25})`;
        ctx.fill();

        ctx.beginPath();
        ctx.arc(px, py, 3, 0, Math.PI * 2);
        ctx.fillStyle = '#00ffa3';
        ctx.fill();
      });

      // 中心核心原点
      ctx.beginPath();
      ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
      ctx.fillStyle = '#00f0ff';
      ctx.fill();

      radarRaf = requestAnimationFrame(frame);
    };
    radarRaf = requestAnimationFrame(frame);
  }

  /* ========================================================================
     板块 D：近 7 日访问柱状 & AI 调用折线组合图
     ======================================================================== */
  let dailyHoverIdx = -1;
  function drawDailyChart(daily) {
    const canvas = $('chart-daily');
    if (!canvas || !Array.isArray(daily) || !daily.length) return;
    const { ctx, w, h } = setupCanvas(canvas);
    const pad = { top: 18, right: 14, bottom: 24, left: 30 };
    const cw = w - pad.left - pad.right;
    const ch = h - pad.top - pad.bottom;

    const pvs = daily.map(d => d.visits || 0);
    const ais = daily.map(d => (d.aiImages || 0) + (d.aiTts || 0));
    const maxVal = Math.max(4, ...pvs, ...ais);
    const niceMax = Math.ceil(maxVal * 1.2);

    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= 3; i++) {
      const y = pad.top + ch - (i / 3) * ch;
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.09)';
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(pad.left + cw, y);
      ctx.stroke();
      ctx.fillStyle = '#5d7392';
      ctx.fillText(String(Math.round((niceMax * i) / 3)), pad.left - 5, y);
    }

    const slotW = cw / daily.length;
    const barW = Math.min(26, slotW * 0.48);

    // 柱状：PV
    daily.forEach((d, i) => {
      const cx = pad.left + slotW * i + slotW / 2;
      const bh = Math.max(2, ((d.visits || 0) / niceMax) * ch);
      const y = pad.top + ch - bh;
      const grad = ctx.createLinearGradient(0, y, 0, pad.top + ch);
      grad.addColorStop(0, i === dailyHoverIdx ? '#00ffa3' : '#00f0ff');
      grad.addColorStop(1, 'rgba(0, 240, 255, 0.16)');
      ctx.fillStyle = grad;
      ctx.fillRect(cx - barW / 2, y, barW, bh);

      ctx.fillStyle = '#7b92b2';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText(d.date, cx, pad.top + ch + 6);
    });

    // 折线：AI 调用
    ctx.save();
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 2;
    ctx.shadowColor = '#f59e0b';
    ctx.shadowBlur = 7;
    ctx.beginPath();
    daily.forEach((d, i) => {
      const cx = pad.left + slotW * i + slotW / 2;
      const y = pad.top + ch - (ais[i] / niceMax) * ch;
      if (i === 0) ctx.moveTo(cx, y);
      else ctx.lineTo(cx, y);
    });
    ctx.stroke();
    ctx.restore();

    daily.forEach((d, i) => {
      const cx = pad.left + slotW * i + slotW / 2;
      const y = pad.top + ch - (ais[i] / niceMax) * ch;
      ctx.beginPath();
      ctx.arc(cx, y, i === dailyHoverIdx ? 4.5 : 3, 0, Math.PI * 2);
      ctx.fillStyle = '#f59e0b';
      ctx.fill();
    });
  }

  /* ========================================================================
     板块 E：设备发光环形图
     ======================================================================== */
  function drawDeviceDonut(devices) {
    const canvas = $('chart-device');
    if (!canvas) return;
    const size = 112;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== size * dpr || canvas.height !== size * dpr) {
      canvas.width = size * dpr;
      canvas.height = size * dpr;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);

    const entries = Object.entries(devices || {}).sort((a, b) => b[1] - a[1]);
    const total = entries.reduce((s, [, v]) => s + v, 0);
    $('device-total').textContent = String(total);

    const colors = ['#00f0ff', '#00ffa3', '#7c8cff', '#f59e0b'];
    const cx = size / 2;
    const cy = size / 2;
    const r = 44;

    if (!total) {
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
      ctx.lineWidth = 10;
      ctx.stroke();
      $('device-legend').innerHTML = '<div class="empty-tip">暂无终端样本</div>';
      return;
    }

    let angle = -Math.PI / 2;
    const labelMap = { Desktop: '桌面端', Mobile: '手机端', Tablet: '平板端' };
    entries.forEach(([k, v], i) => {
      const slice = (v / total) * Math.PI * 2;
      ctx.beginPath();
      ctx.arc(cx, cy, r, angle, angle + slice - 0.04);
      ctx.strokeStyle = colors[i % colors.length];
      ctx.lineWidth = 10;
      ctx.lineCap = 'butt';
      ctx.stroke();
      angle += slice;
    });

    $('device-legend').innerHTML = entries
      .map(([k, v], i) => {
        const pct = Math.round((v / total) * 100);
        return `
          <div class="dev-leg-item">
            <span class="dev-leg-left"><i class="dev-leg-dot" style="background:${colors[i % colors.length]}"></i>${escapeHtml(labelMap[k] || k)}</span>
            <strong class="mono">${pct}% (${v})</strong>
          </div>
        `;
      })
      .join('');
  }

  function renderMiniBars(elId, objOrList, barClass = '') {
    const el = $(elId);
    if (!el) return;
    const list = Array.isArray(objOrList)
      ? objOrList
      : Object.entries(objOrList || {}).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count).slice(0, 4);

    if (!list.length) {
      el.innerHTML = '<div class="empty-tip">暂无统计数据</div>';
      return;
    }
    const max = Math.max(1, ...list.map(x => x.count));
    el.innerHTML = list
      .map(item => `
        <div class="bar-item">
          <div class="bar-top">
            <span>${escapeHtml(item.name)}</span>
            <strong>${item.count}</strong>
          </div>
          <div class="bar-track"><div class="bar-fill ${barClass}" style="width:${Math.max(4, Math.round((item.count / max) * 100))}%"></div></div>
        </div>
      `)
      .join('');
  }

  /* ========================================================================
     实时流水筛选与渲染
     ======================================================================== */
  function renderStreamTable() {
    const tbody = $('stream-tbody');
    const logs = (lastData && lastData.recentLogs) || [];
    const q = streamQuery.trim().toLowerCase();

    const filtered = logs.filter(row => {
      if (streamFilter === 'visit' && row.event_type !== 'visit') return false;
      if (streamFilter === 'auth' && !['login', 'register'].includes(row.event_type)) return false;
      if (streamFilter === 'create' && !['ai_image', 'ai_tts', 'ai_script', 'export'].includes(row.event_type)) return false;
      if (q) {
        const hay = `${row.ip_address} ${row.username} ${row.region} ${row.browser_name} ${row.os_name}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    $('stream-count-badge').textContent = `${filtered.length} 条`;

    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="empty-cell">当前筛选下暂无访客流水</td></tr>';
      return;
    }

    const prevMaxId = lastSeenLogId;
    const newestId = Math.max(...logs.map(r => Number(r.id) || 0), 0);

    tbody.innerHTML = filtered
      .slice(0, 50)
      .map(row => {
        const isNew = prevMaxId > 0 && Number(row.id) > prevMaxId;
        const ev = row.event_type || 'visit';
        const evLabel = EVENT_LABELS[ev] || ev;
        const term = `${row.device_type === 'Mobile' ? '手机' : (row.device_type === 'Tablet' ? '平板' : 'PC')} · ${row.browser_name || '-'}`;
        return `
          <tr class="${isNew ? 'row-new' : ''}">
            <td class="mono">${formatBjTime(row.created_at)}</td>
            <td><strong>${escapeHtml(row.username || '游客')}</strong></td>
            <td><span class="ev-tag ev-${escapeHtml(ev)}">${escapeHtml(evLabel)}</span></td>
            <td><span class="ip-pill" title="${escapeHtml(row.ip_address)}">${escapeHtml(row.ip_address || '未知')}</span></td>
            <td title="${escapeHtml(row.region)}">${escapeHtml(row.region || '未知地区')}</td>
            <td title="${escapeHtml(row.os_name + ' / ' + row.browser_name)}">${escapeHtml(term)}</td>
          </tr>
        `;
      })
      .join('');

    if (newestId > lastSeenLogId) lastSeenLogId = newestId;
  }

  /* ========================================================================
     实时额度舱：蚂蚁数科 Credit 弧形仪表盘 + 今日防刷配额条
     ======================================================================== */
  function drawCreditGauge(pct) {
    const canvas = $('chart-credit-gauge');
    if (!canvas) return;
    const size = 116;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== size * dpr || canvas.height !== size * dpr) {
      canvas.width = size * dpr;
      canvas.height = size * dpr;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);

    const cx = size / 2;
    const cy = size / 2;
    const r = 46;
    const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
    const color = clamped < 10 ? '#fb7185' : (clamped < 30 ? '#f59e0b' : '#00ffa3');
    const colorEnd = clamped < 10 ? '#f43f5e' : (clamped < 30 ? '#fbbf24' : '#00f0ff');

    // 背景轨道
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.lineWidth = 10;
    ctx.stroke();

    // 发光进度弧
    const startAngle = -Math.PI / 2;
    const endAngle = startAngle + (clamped / 100) * Math.PI * 2;
    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, color);
    grad.addColorStop(1, colorEnd);

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, r, startAngle, endAngle);
    ctx.strokeStyle = grad;
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.shadowColor = color;
    ctx.shadowBlur = 10;
    ctx.stroke();
    ctx.restore();
  }

  function renderQuota(quota, kpis) {
    if (!quota) return;
    const pct = Number(quota.remainingPct ?? 0);
    const rem = Number(quota.remainingCredits ?? 0);
    const total = Number(quota.totalCredits ?? 2000);
    const stateCls = pct < 10 ? 'danger' : (pct < 30 ? 'warn' : '');
    const stateLabel = pct < 10 ? '偏低预警' : (pct < 30 ? '注意余量' : '余额充裕');

    drawCreditGauge(pct);
    $('credit-plan-sub').textContent = `${quota.planName || 'Token Plan for Agent'} · 自动按次实时扣减`;
    $('credit-pct').textContent = `${pct.toFixed(1)}%`;
    const tagEl = $('credit-status-tag');
    tagEl.textContent = stateLabel;
    tagEl.className = 'credit-status-tag ' + stateCls;

    const remEl = $('credit-remaining');
    remEl.textContent = rem.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    remEl.className = 'credit-big-num ' + stateCls;
    $('credit-total').textContent = total.toLocaleString('zh-CN', { maximumFractionDigits: 2 });

    $('credit-est-img').textContent = `≈ ${Number(quota.estImagesLeft || 0).toLocaleString('zh-CN')} 张`;
    $('credit-est-tts').textContent = `≈ ${Number(quota.estTtsLeft || 0).toLocaleString('zh-CN')} 段`;
    $('credit-expiry').textContent = `${quota.expiresAt || '--'} · 剩 ${quota.daysUntilExpiry ?? '--'} 天`;

    const ded = Number(quota.deductedSinceCalibration || 0);
    const cc = quota.callsSinceCalibration || {};
    const ccTotal = Number(cc.image || 0) + Number(cc.tts || 0) + Number(cc.script || 0);
    $('credit-deducted').textContent = `-${ded.toFixed(2)} Cr · ${ccTotal} 次`;

    $('credit-cal-note').textContent =
      `最近校准：${formatBjTime(quota.calibratedAt, true)}（${quota.updatedBy || '控制台核对'}）· 蚂蚁数科开放接口暂不返回 Credit 余额，已按每次成功调用实时扣减，可随时点击「校准余额」`;

    // 今日防刷配额
    const d = quota.daily || {};
    nextResetIso = d.nextResetIso || '';
    updateResetCountdown();
    $('quota-viewer-sub').textContent = `当前账号：${d.viewer || '创作者'} · 实时读取云端防刷上限`;

    const imgLim = Math.max(1, Number(d.imageLimit || 10));
    const imgUsed = Number(d.imageUsed || 0);
    const imgRem = Number(d.imageRemaining ?? Math.max(0, imgLim - imgUsed));
    const imgRemPct = Math.max(0, Math.min(100, Math.round((imgRem / imgLim) * 100)));
    $('quota-img-text').textContent = `剩 ${imgRem} / ${imgLim} 张`;
    $('quota-img-used').textContent = `已用 ${imgUsed} 张`;
    const imgBar = $('quota-img-bar');
    imgBar.style.width = `${imgRemPct}%`;
    imgBar.className = 'quota-bar-fill ' + (imgRemPct <= 10 ? 'danger' : (imgRemPct <= 30 ? 'warn' : 'fill-cyan'));

    const ttsLim = Math.max(1, Number(d.ttsLimit || 50));
    const ttsUsed = Number(d.ttsUsed || 0);
    const ttsRem = Number(d.ttsRemaining ?? Math.max(0, ttsLim - ttsUsed));
    const ttsRemPct = Math.max(0, Math.min(100, Math.round((ttsRem / ttsLim) * 100)));
    $('quota-tts-text').textContent = `剩 ${ttsRem} / ${ttsLim} 段`;
    $('quota-tts-used').textContent = `已用 ${ttsUsed} 段`;
    const ttsBar = $('quota-tts-bar');
    ttsBar.style.width = `${ttsRemPct}%`;
    ttsBar.className = 'quota-bar-fill ' + (ttsRemPct <= 10 ? 'danger' : (ttsRemPct <= 30 ? 'warn' : 'fill-indigo'));

    $('quota-site-summary').textContent =
      `全站今日消耗：生图 ${kpis.todayAiImages || 0} 张 · 配音 ${kpis.todayAiTts || 0} 段 · 预估 ${Number(quota.todayEstimatedCredits || 0).toFixed(2)} Credit`;

    // Supabase 免费版水位 & 单价系数
    const sb = quota.supabase || {};
    const mauUsed = Number(sb.mauUsed ?? kpis.totalRegistered ?? 0);
    const mauLim = Number(sb.mauLimit || 50000);
    $('infra-mau-text').textContent = `${mauUsed.toLocaleString('zh-CN')} / ${mauLim.toLocaleString('zh-CN')} MAU`;
    $('infra-mau-bar').style.width = `${Math.max(2, Math.min(100, (mauUsed / mauLim) * 100))}%`;
    $('infra-week-ai').textContent = `生图 ${kpis.weekAiImages || 0} 张 · 配音 ${kpis.weekAiTts || 0} 段`;

    const u = quota.unitCosts || {};
    $('infra-unit-costs').textContent = `图 ${u.image ?? 20} · 音 ${u.tts ?? 0.38} · 稿 ${u.script ?? 0.3} Cr`;

    // 在顶部 KPI 副标题同步展示 Credit 余量速览
    $('kpi-ai-sub').textContent = `生图 ${kpis.todayAiImages || 0} · 配音 ${kpis.todayAiTts || 0} · 剩 ${Math.round(rem).toLocaleString('zh-CN')} Cr`;
  }

  function openCalibrateModal() {
    const q = (lastData && lastData.quota) || {};
    const u = q.unitCosts || {};
    $('cal-remaining').value = q.remainingCredits !== undefined ? Number(q.remainingCredits).toFixed(2) : '1847.30';
    $('cal-total').value = q.totalCredits !== undefined ? String(q.totalCredits) : '2000';
    $('cal-expires').value = q.expiresAt || '2027-01-20';
    $('cal-cost-img').value = u.image !== undefined ? String(u.image) : '20';
    $('cal-cost-tts').value = u.tts !== undefined ? String(u.tts) : '0.38';
    $('cal-cost-script').value = u.script !== undefined ? String(u.script) : '0.3';
    $('cal-error').classList.add('hidden');
    $('quota-cal-modal').classList.remove('hidden');
  }

  function closeCalibrateModal() {
    $('quota-cal-modal').classList.add('hidden');
  }

  /* ========================================================================
     渲染全部大屏数据
     ======================================================================== */
  function renderDashboard(data) {
    lastData = data;
    const k = data.kpis || {};

    // 顶部延迟与节点状态
    $('cmd-node-status').textContent = `SG 节点 · ${data.queryLatencyMs || 0}ms · ${data.beijingDate || ''}`;
    $('probe-ip').textContent = data.viewerIp || '未知';
    $('probe-sync').textContent = formatBjTime(data.serverTime);
    $('probe-latency').textContent = `${data.queryLatencyMs || 0} ms`;

    // 6 大核心 KPI
    animateNumber('kpi-online', k.onlineNow);
    const mobOnline = (data.onlineSessions || []).filter(s => s.device_type === 'Mobile').length;
    const deskOnline = Math.max(0, (data.onlineSessions || []).length - mobOnline);
    $('kpi-online-sub').textContent = `桌面 ${deskOnline} · 移动 ${mobOnline} · 95s 心跳`;

    animateNumber('kpi-pv', k.todayVisits);
    $('kpi-pv-sub').textContent = `今日 UV: ${k.todayUv || 0} · 昨日 PV: ${k.yesterdayVisits || 0}`;
    const pvDeltaEl = $('kpi-pv-delta');
    if (k.yesterdayVisits > 0) {
      const pct = Math.round(((k.todayVisits - k.yesterdayVisits) / k.yesterdayVisits) * 100);
      pvDeltaEl.textContent = `${pct >= 0 ? '+' : ''}${pct}%`;
      pvDeltaEl.className = 'kpi-chip ' + (pct >= 0 ? 'up' : 'down');
    } else {
      pvDeltaEl.textContent = k.todayVisits > 0 ? 'NEW' : '--';
      pvDeltaEl.className = 'kpi-chip';
    }

    animateNumber('kpi-reg', k.todayRegistrations);
    $('kpi-reg-sub').textContent = `累计总注册: ${k.totalRegistered || 0} 账号`;

    animateNumber('kpi-ip', k.todayUniqueIps);
    const topReg = (data.topRegions && data.topRegions[0] && data.topRegions[0].name) || '暂无';
    $('kpi-ip-sub').textContent = `主要来源: ${topReg}`;

    const aiTotal = (k.todayAiImages || 0) + (k.todayAiTts || 0);
    animateNumber('kpi-ai', aiTotal);
    $('kpi-ai-sub').textContent = `生图 ${k.todayAiImages || 0} 张 · 配音 ${k.todayAiTts || 0} 段`;

    if (data.quota) renderQuota(data.quota, k);

    animateNumber('kpi-projects', k.totalProjects);
    $('kpi-projects-sub').textContent = `今日导出成片: ${k.todayExports || 0} 次`;

    // 在线用户列表
    const sessions = data.onlineSessions || [];
    $('radar-count-badge').textContent = `${sessions.length} ONLINE`;
    $('online-list').innerHTML = sessions.length
      ? sessions
          .slice(0, 10)
          .map(s => `
            <div class="online-row">
              <div class="online-row-left">
                <span class="online-row-dot"></span>
                <span class="online-row-name">${escapeHtml(s.username || '游客')}</span>
              </div>
              <span class="online-row-meta">${escapeHtml(s.ip_address || '未知')} · ${formatDurationShort(s.first_seen_at)}</span>
            </div>
          `)
          .join('')
      : '<div class="empty-tip">当前暂无活跃会话</div>';

    // 图表绘制
    drawHourlyChart(data.hourly);
    drawDailyChart(data.dailyTrend);
    drawDeviceDonut(data.devices);
    renderMiniBars('browser-bars', data.browsers, 'bar-fill-indigo');
    renderMiniBars('region-bars', (data.topRegions || []).slice(0, 4));

    // 高频 IP 安全预警
    const ips = data.topIps || [];
    $('ip-rank-list').innerHTML = ips.length
      ? ips
          .slice(0, 5)
          .map(it => `
            <div class="ip-rank-row ${it.count >= 25 ? 'warn' : ''}">
              <span class="ip-pill" title="${escapeHtml(it.region)}">${escapeHtml(it.ip)}</span>
              <span style="color:#8da3c2">${escapeHtml(it.lastUser)}</span>
              <span class="ip-rank-cnt">${it.count}次</span>
            </div>
          `)
          .join('')
      : '<div class="empty-tip">暂无 IP 记录</div>';

    // 转化漏斗
    const f = data.funnel || {};
    const funnelItems = [
      { label: '访客 UV', val: f.visitors || 0, color: 'linear-gradient(90deg,#00f0ff,#38bdf8)' },
      { label: '登录用户', val: f.loggedIn || 0, color: 'linear-gradient(90deg,#00ffa3,#00f0ff)' },
      { label: 'AI 创作', val: f.aiCreated || 0, color: 'linear-gradient(90deg,#7c8cff,#38bdf8)' },
      { label: '导出成片', val: f.exported || 0, color: 'linear-gradient(90deg,#f59e0b,#fb7185)' }
    ];
    const fMax = Math.max(1, ...funnelItems.map(x => x.val));
    $('funnel-wrap').innerHTML = funnelItems
      .map(x => `
        <div class="funnel-row">
          <span class="funnel-name">${x.label}</span>
          <div class="funnel-track"><div class="funnel-bar" style="width:${x.val > 0 ? Math.max(6, Math.round((x.val / fMax) * 100)) : 0}%;background:${x.color}"></div></div>
          <span class="funnel-val">${x.val}</span>
        </div>
      `)
      .join('');

    // 最新注册账号
    const users = data.recentUsers || [];
    $('recent-users-list').innerHTML = users.length
      ? users
          .slice(0, 4)
          .map(u => `
            <div class="ru-row">
              <span class="ru-name">${escapeHtml(u.nickname)} (${escapeHtml(u.account)})</span>
              <span class="mono">${formatBjTime(u.createdAt, true)}</span>
            </div>
          `)
          .join('')
      : '<div class="empty-tip">暂无注册记录</div>';

    // 实时流水表
    renderStreamTable();
  }

  async function fetchDashboard() {
    if (!cloud || !cloud.enabled) {
      showAlert('云端分析服务尚未配置');
      return;
    }
    try {
      const data = await cloud.invokeAnalytics({ action: 'dashboard' }, { requireAuth: true });
      showAlert('');
      renderDashboard(data);
    } catch (err) {
      const msg = (err && err.message) || '数据拉取失败';
      if (/登录|过期|失效|401/.test(msg)) {
        showGate('登录状态已过期，请重新登录查看实时大屏');
        return;
      }
      showAlert('实时数据同步异常：' + msg);
      $('cmd-node-status').textContent = 'SG 节点 · 重连中';
    }
  }

  function startPolling() {
    if (tickTimer) clearInterval(tickTimer);
    countdown = POLL_INTERVAL_SEC;
    tickTimer = setInterval(() => {
      updateClock();
      if (!autoPoll || $('dash-main').classList.contains('hidden')) return;
      countdown--;
      if (countdown <= 0) {
        countdown = POLL_INTERVAL_SEC;
        fetchDashboard();
      }
      $('poll-text').textContent = `自动 ${countdown}s`;
    }, 1000);
  }

  /* ========================================================================
     图表面板交互 Tooltip & 事件绑定
     ======================================================================== */
  function bindChartTooltips() {
    const hCanvas = $('chart-hourly');
    const hTip = $('tooltip-hourly');
    hCanvas.addEventListener('mousemove', e => {
      if (!lastData || !lastData.hourly) return;
      const rect = hCanvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const ratio = (x - 34) / Math.max(1, rect.width - 50);
      const idx = Math.max(0, Math.min(23, Math.round(ratio * 23)));
      if (idx !== hourlyHoverIdx) {
        hourlyHoverIdx = idx;
        drawHourlyChart(lastData.hourly);
      }
      const pv = lastData.hourly.visits[idx] || 0;
      const ev = lastData.hourly.events[idx] || 0;
      hTip.innerHTML = `<div style="color:#00f0ff">${lastData.hourly.labels[idx]}</div><div>浏览 PV: ${pv}</div><div>交互事件: ${ev}</div>`;
      hTip.style.left = Math.min(rect.width - 120, Math.max(8, x + 12)) + 'px';
      hTip.style.top = '14px';
      hTip.classList.remove('hidden');
    });
    hCanvas.addEventListener('mouseleave', () => {
      hourlyHoverIdx = -1;
      hTip.classList.add('hidden');
      if (lastData) drawHourlyChart(lastData.hourly);
    });

    const dCanvas = $('chart-daily');
    const dTip = $('tooltip-daily');
    dCanvas.addEventListener('mousemove', e => {
      if (!lastData || !Array.isArray(lastData.dailyTrend) || !lastData.dailyTrend.length) return;
      const rect = dCanvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const n = lastData.dailyTrend.length;
      const idx = Math.max(0, Math.min(n - 1, Math.floor(((x - 30) / Math.max(1, rect.width - 44)) * n)));
      if (idx !== dailyHoverIdx) {
        dailyHoverIdx = idx;
        drawDailyChart(lastData.dailyTrend);
      }
      const item = lastData.dailyTrend[idx];
      dTip.innerHTML =
        `<div style="color:#00f0ff">${item.fullDate}</div>` +
        `<div>PV: ${item.visits} / UV: ${item.uv}</div>` +
        `<div style="color:#f59e0b">生图: ${item.aiImages} / 配音: ${item.aiTts}</div>` +
        `<div style="color:#00ffa3">注册: ${item.registrations}</div>`;
      dTip.style.left = Math.min(rect.width - 135, Math.max(8, x + 10)) + 'px';
      dTip.style.top = '10px';
      dTip.classList.remove('hidden');
    });
    dCanvas.addEventListener('mouseleave', () => {
      dailyHoverIdx = -1;
      dTip.classList.add('hidden');
      if (lastData) drawDailyChart(lastData.dailyTrend);
    });
  }

  function bindEvents() {
    $('btn-refresh-now').addEventListener('click', () => {
      countdown = POLL_INTERVAL_SEC;
      $('poll-text').textContent = autoPoll ? `自动 ${countdown}s` : '已暂停';
      fetchDashboard();
    });

    $('btn-toggle-poll').addEventListener('click', () => {
      autoPoll = !autoPoll;
      $('poll-dot').classList.toggle('paused', !autoPoll);
      $('poll-text').textContent = autoPoll ? `自动 ${countdown}s` : '已暂停';
    });

    $('btn-fullscreen').addEventListener('click', () => {
      if (!document.fullscreenElement) {
        document.documentElement.requestFullscreen().catch(() => {});
      } else {
        document.exitFullscreen().catch(() => {});
      }
    });

    document.querySelectorAll('#stream-filters .f-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        streamFilter = btn.dataset.filter || 'all';
        document.querySelectorAll('#stream-filters .f-pill').forEach(b => b.classList.toggle('active', b === btn));
        renderStreamTable();
      });
    });

    $('btn-open-calibrate').addEventListener('click', openCalibrateModal);
    $('btn-cal-close').addEventListener('click', closeCalibrateModal);
    $('btn-cal-cancel').addEventListener('click', closeCalibrateModal);
    $('quota-cal-modal').addEventListener('click', e => {
      if (e.target === $('quota-cal-modal')) closeCalibrateModal();
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !$('quota-cal-modal').classList.contains('hidden')) {
        closeCalibrateModal();
      }
    });

    $('quota-cal-form').addEventListener('submit', async e => {
      e.preventDefault();
      const errEl = $('cal-error');
      const submitBtn = $('btn-cal-submit');
      errEl.classList.add('hidden');

      const remainingCredits = Number($('cal-remaining').value);
      const totalCredits = Number($('cal-total').value);
      const expiresAt = $('cal-expires').value.trim();

      if (!Number.isFinite(totalCredits) || totalCredits < 1) {
        errEl.textContent = '请填写有效的套餐总 Credit';
        errEl.classList.remove('hidden');
        return;
      }
      if (!Number.isFinite(remainingCredits) || remainingCredits < 0 || remainingCredits > totalCredits) {
        errEl.textContent = '剩余 Credit 必须在 0 与套餐总额度之间';
        errEl.classList.remove('hidden');
        return;
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(expiresAt)) {
        errEl.textContent = '请选择有效的到期日期';
        errEl.classList.remove('hidden');
        return;
      }

      submitBtn.disabled = true;
      submitBtn.textContent = '同步中...';
      try {
        await cloud.invokeAnalytics({
          action: 'calibrate_quota',
          remainingCredits,
          totalCredits,
          expiresAt,
          costImage: $('cal-cost-img').value,
          costTts: $('cal-cost-tts').value,
          costScript: $('cal-cost-script').value
        }, { requireAuth: true });
        closeCalibrateModal();
        await fetchDashboard();
      } catch (err) {
        errEl.textContent = (err && err.message) || '校准保存失败';
        errEl.classList.remove('hidden');
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = '保存并同步余额';
      }
    });

    $('stream-search').addEventListener('input', e => {
      streamQuery = e.target.value || '';
      renderStreamTable();
    });

    $('dash-login-form').addEventListener('submit', async e => {
      e.preventDefault();
      const btn = $('dash-login-btn');
      const errEl = $('dash-login-error');
      errEl.classList.add('hidden');
      btn.disabled = true;
      btn.textContent = '鉴权连接中...';
      try {
        await cloud.signIn({
          account: $('dash-login-account').value.trim(),
          password: $('dash-login-password').value
        }, true);
        if (telemetry) telemetry.track('login', { source: 'dashboard' });
        showDashboard();
        startRadarLoop();
        await fetchDashboard();
      } catch (err) {
        errEl.textContent = err.message || '登录失败';
        errEl.classList.remove('hidden');
      } finally {
        btn.disabled = false;
        btn.textContent = '解锁实时指挥大屏';
      }
    });

    window.addEventListener('resize', () => {
      if (lastData) {
        drawHourlyChart(lastData.hourly);
        drawDailyChart(lastData.dailyTrend);
        drawDeviceDonut(lastData.devices);
      }
    });

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(() => {
        if (lastData && !$('dash-main').classList.contains('hidden')) {
          drawHourlyChart(lastData.hourly);
          drawDailyChart(lastData.dailyTrend);
          drawDeviceDonut(lastData.devices);
        }
      });
      ['chart-hourly', 'chart-daily'].forEach(id => {
        const el = $(id);
        if (el && el.parentElement) ro.observe(el.parentElement);
      });
    }

    window.addEventListener('xuzhen:session-expired', () => {
      showGate('登录状态已失效，请重新登录');
    });

    bindChartTooltips();
  }

  /* ========================================================================
     启动大屏
     ======================================================================== */
  (async function boot() {
    updateClock();
    bindEvents();
    startPolling();

    // 观测者自身也上报真实在线心跳，确保实时雷达立即可见自身在线节点
    if (telemetry) telemetry.init('/dashboard');

    if (!cloud || !cloud.enabled || !cloud.session) {
      showGate('');
      return;
    }

    try {
      await cloud.getValidToken();
      showDashboard();
      startRadarLoop();
      await fetchDashboard();
    } catch (err) {
      showGate('');
    }
  })();
})(window.MCP);
