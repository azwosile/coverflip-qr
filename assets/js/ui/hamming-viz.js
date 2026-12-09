/**
 * Section 2 · Reed-Solomon Dual Hamming Sphere Canvas Dashboard & Codeword Breakdown
 *
 * - HiDPI (DPR-scaled) geometric rendering that adapts live to Light / Dark theme tokens.
 * - Exact 2D trilateration of current received codeword vector W against B(C1, t) and B(C2, t),
 *   plus ghost trajectory for coverCols 0 -> 6.
 * - Interactive codeword role table linked to Stage X-Ray highlighting.
 * - Pure DOM construction without raw HTML string injection.
 */

import { ROTATION_EDGE_LABELS, setText, store } from './state.js';

const ROLES = Object.freeze(['shared', 'groupA', 'groupB', 'trigger']);

/**
 * Read active CSS theme tokens from :root for crisp canvas synchronization.
 */
function readThemePalette() {
  const cs = getComputedStyle(document.documentElement);
  const get = (prop, fallback) => cs.getPropertyValue(prop).trim() || fallback;
  const isDark = document.documentElement.dataset.theme === 'dark';

  return {
    isDark,
    bgCanvas: get('--bg-subtle', isDark ? '#1a2333' : '#ebeff5'),
    bgSurface: get('--bg-surface', isDark ? '#131a26' : '#ffffff'),
    inkPrimary: get('--ink-primary', isDark ? '#eef2f8' : '#0f141e'),
    inkSecondary: get('--ink-secondary', isDark ? '#a8b4c7' : '#3f495a'),
    inkMuted: get('--ink-muted', isDark ? '#8a98ae' : '#535f73'),
    borderHairline: get('--border-hairline', isDark ? '#233044' : '#d1d8e3'),
    borderStrong: get('--border-strong', isDark ? '#374863' : '#aebacc'),
    signalA: get('--signal-a', isDark ? '#4f8bff' : '#1a47c7'),
    signalB: get('--signal-b', isDark ? '#10b981' : '#047857'),
    signalOver: get('--signal-over', isDark ? '#f59e0b' : '#b45309'),
    signalDead: get('--signal-dead', isDark ? '#fb7185' : '#be123c'),
    fontSans: get('--font-sans', 'sans-serif'),
    fontMono: get('--font-mono', 'monospace'),
  };
}

/**
 * Convert a hex color (#rrggbb) to rgba with given alpha; passes through non-hex gracefully.
 */
function withAlpha(color, alpha) {
  const c = String(color || '').trim();
  if (c.startsWith('#') && (c.length === 7 || c.length === 4)) {
    let r;
    let g;
    let b;
    if (c.length === 7) {
      r = parseInt(c.slice(1, 3), 16);
      g = parseInt(c.slice(3, 5), 16);
      b = parseInt(c.slice(5, 7), 16);
    } else {
      r = parseInt(c[1] + c[1], 16);
      g = parseInt(c[2] + c[2], 16);
      b = parseInt(c[3] + c[3], 16);
    }
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }
  return c;
}

/**
 * Project a point (dA, dB) in Hamming space onto 2D plane with C1 at (0, 0) and C2 at (dMin, 0).
 * Uses exact triangle trilateration with clamping for geometric cleanliness.
 */
function trilaterateByteCoords(dA, dB, dMin, maxYBytes) {
  const x = (dA * dA - dB * dB + dMin * dMin) / (2 * dMin);
  const clampedX = Math.max(-dMin * 0.25, Math.min(dMin * 1.25, x));
  const ySq = Math.max(0, dA * dA - clampedX * clampedX);
  let y = Math.sqrt(ySq);
  if (y > maxYBytes) y = maxYBytes;
  return { x: clampedX, y };
}

/**
 * Draw rounded pill rectangle helper.
 */
function drawRoundedRect(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

/**
 * Draw the Dual Hamming Sphere dashboard onto `#hamming-sphere-canvas`.
 */
function renderHammingSphereCanvas(canvas, solution, evalState, trajectory) {
  if (!canvas || !solution || !evalState) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const rect = canvas.getBoundingClientRect();
  const cssW = Math.max(300, Math.round(rect.width || 640));
  const cssH = Math.max(180, Math.round(rect.height || Math.round((cssW * 9) / 16)));
  const dpr = Math.min(window.devicePixelRatio || 1, 3);

  const targetW = Math.round(cssW * dpr);
  const targetH = Math.round(cssH * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const pal = readThemePalette();

  // 1. Background + subtle precision dot grid
  ctx.fillStyle = pal.bgCanvas;
  ctx.fillRect(0, 0, cssW, cssH);

  ctx.fillStyle = pal.isDark ? 'rgba(226, 234, 246, 0.07)' : 'rgba(15, 20, 30, 0.06)';
  const gridStep = 20;
  for (let gx = gridStep; gx < cssW; gx += gridStep) {
    for (let gy = gridStep; gy < cssH; gy += gridStep) {
      ctx.fillRect(gx, gy, 1, 1);
    }
  }

  const { dMin, t } = solution.profile;
  const { dA, dB, state, coverCols } = evalState;

  // 2. Compute scale so two spheres of radius t separated by dMin = 2t + 1 fit with generous margins
  const topPad = 48;
  const botPad = 56;
  const sidePad = 30;
  const usableW = cssW - sidePad * 2;
  const usableH = cssH - topPad - botPad;
  const pxPerByte = Math.min(usableW / (dMin + 2 * t), usableH / (2 * t));

  const radiusPx = t * pxPerByte;
  const centerDistPx = dMin * pxPerByte;
  const midX = cssW / 2;
  const cy = topPad + usableH / 2 + 4;
  const c1x = midX - centerDistPx / 2;
  const c2x = midX + centerDistPx / 2;

  const isA = state === 'A';
  const isB = state === 'B';
  const isDead = state === 'DEAD_ZONE' || state === 'TIMING_COLLISION';
  const isOverCover = isB && coverCols >= 5;

  // 3. Top d_min dimension ruler between C1 and C2
  const rulerY = Math.max(22, cy - radiusPx - 18);
  ctx.save();
  ctx.strokeStyle = pal.borderStrong;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(c1x, rulerY);
  ctx.lineTo(c2x, rulerY);
  ctx.moveTo(c1x, rulerY - 4);
  ctx.lineTo(c1x, rulerY + 4);
  ctx.moveTo(c2x, rulerY - 4);
  ctx.lineTo(c2x, rulerY + 4);
  ctx.stroke();

  const dimLabel = `d_min = ${dMin} B  (2t + 1, t = ${t})`;
  ctx.font = `600 11.5px ${pal.fontMono}`;
  const dimMetrics = ctx.measureText(dimLabel);
  const pillW = dimMetrics.width + 14;
  const pillH = 20;
  ctx.fillStyle = pal.bgSurface;
  drawRoundedRect(ctx, midX - pillW / 2, rulerY - pillH / 2, pillW, pillH, 4);
  ctx.fill();
  ctx.strokeStyle = pal.borderHairline;
  ctx.stroke();
  ctx.fillStyle = pal.inkSecondary;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(dimLabel, midX, rulerY + 0.5);
  ctx.restore();

  // 4. Dead-zone central vertical gap band (strictly between the two disjoint spheres)
  const gapLeft = c1x + radiusPx;
  const gapRight = c2x - radiusPx;
  if (gapRight > gapLeft) {
    ctx.save();
    ctx.fillStyle = withAlpha(pal.signalDead, isDead ? 0.18 : 0.08);
    ctx.fillRect(gapLeft, cy - radiusPx * 0.92, gapRight - gapLeft, radiusPx * 1.84);
    ctx.restore();
  }

  // 5. Sphere B(C1, t) and Sphere B(C2, t)
  const drawSphere = (cx, color, active, labelTop, labelSub) => {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radiusPx, 0, Math.PI * 2);
    ctx.fillStyle = withAlpha(color, active ? (pal.isDark ? 0.22 : 0.14) : (pal.isDark ? 0.09 : 0.06));
    ctx.fill();

    ctx.lineWidth = active ? 2.2 : 1.3;
    ctx.strokeStyle = withAlpha(color, active ? 0.95 : 0.48);
    if (!active) ctx.setLineDash([5, 4]);
    ctx.stroke();
    ctx.setLineDash([]);

    // Subtle inner reference ring at radius = a (nominal split distance)
    const innerR = Math.min(solution.profile.split.a, t - 1) * pxPerByte;
    if (innerR > 16) {
      ctx.beginPath();
      ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
      ctx.strokeStyle = withAlpha(color, 0.16);
      ctx.lineWidth = 1;
      ctx.stroke();
    }

    // Center marker C1 / C2
    ctx.beginPath();
    ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = pal.bgSurface;
    ctx.stroke();

    // Sphere labels anchored cleanly near lower-outer quadrant
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.font = `700 12.5px ${pal.fontSans}`;
    ctx.fillStyle = color;
    ctx.fillText(labelTop, cx, cy + 12);

    ctx.font = `500 11px ${pal.fontMono}`;
    ctx.fillStyle = pal.inkMuted;
    ctx.fillText(labelSub, cx, cy + 28);
    ctx.restore();
  };

  drawSphere(c1x, pal.signalA, isA, 'C₁ · 通道 A', `r = ${t} B`);
  drawSphere(c2x, pal.signalB, isB, 'C₂ · 通道 B', `r = ${t} B`);

  // 6. Baseline axis connecting C1 to C2
  ctx.save();
  ctx.strokeStyle = pal.borderStrong;
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(c1x + 6, cy);
  ctx.lineTo(c2x - 6, cy);
  ctx.stroke();
  ctx.restore();

  // 7. Trajectory ghost curve for coverCols 0 -> 6
  const maxYBytes = Math.max(3, (usableH * 0.42) / pxPerByte);
  const toScreen = (pt) => ({
    sx: c1x + pt.x * pxPerByte,
    sy: cy - pt.y * pxPerByte,
  });

  if (Array.isArray(trajectory) && trajectory.length > 0) {
    const pts = trajectory.map((ev) => {
      const p = trilaterateByteCoords(ev.dA, ev.dB, dMin, maxYBytes);
      return { ...toScreen(p), ev };
    });

    ctx.save();
    ctx.strokeStyle = pal.isDark ? 'rgba(203, 213, 225, 0.34)' : 'rgba(51, 65, 85, 0.28)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    pts.forEach((p, idx) => {
      if (idx === 0) ctx.moveTo(p.sx, p.sy);
      else ctx.lineTo(p.sx, p.sy);
    });
    ctx.stroke();
    ctx.setLineDash([]);

    // Key anchor markers (0, 2, 4, 6) along trajectory
    for (const p of pts) {
      const c = p.ev.coverCols;
      if (c === coverCols) continue;
      if (c !== 0 && c !== 2 && c !== 4 && c !== 6) continue;
      ctx.beginPath();
      ctx.arc(p.sx, p.sy, 3, 0, Math.PI * 2);
      ctx.fillStyle =
        p.ev.state === 'A'
          ? withAlpha(pal.signalA, 0.65)
          : p.ev.state === 'B'
          ? withAlpha(c >= 5 ? pal.signalOver : pal.signalB, 0.7)
          : withAlpha(pal.signalDead, 0.65);
      ctx.fill();
    }
    ctx.restore();
  }

  // 8. Active vector point W + distance vectors to C1 & C2
  const wBytes = trilaterateByteCoords(dA, dB, dMin, maxYBytes);
  const { sx: wx, sy: wy } = toScreen(wBytes);

  const activeColor = isA
    ? pal.signalA
    : isOverCover
    ? pal.signalOver
    : isB
    ? pal.signalB
    : pal.signalDead;

  // Distance connectors C1 -> W and C2 -> W
  ctx.save();
  ctx.lineWidth = 1.4;
  ctx.setLineDash([3, 3]);

  ctx.strokeStyle = withAlpha(pal.signalA, isA ? 0.85 : 0.4);
  ctx.beginPath();
  ctx.moveTo(c1x, cy);
  ctx.lineTo(wx, wy);
  ctx.stroke();

  ctx.strokeStyle = withAlpha(pal.signalB, isB ? 0.85 : 0.4);
  ctx.beginPath();
  ctx.moveTo(c2x, cy);
  ctx.lineTo(wx, wy);
  ctx.stroke();
  ctx.restore();

  // Outer pulse halo around W
  ctx.save();
  ctx.beginPath();
  ctx.arc(wx, wy, 12, 0, Math.PI * 2);
  ctx.fillStyle = withAlpha(activeColor, 0.22);
  ctx.fill();

  // Core point W
  ctx.beginPath();
  ctx.arc(wx, wy, 6.2, 0, Math.PI * 2);
  ctx.fillStyle = activeColor;
  ctx.fill();
  ctx.lineWidth = 2.2;
  ctx.strokeStyle = pal.bgSurface;
  ctx.stroke();

  // Timing collision cross badge when coverCols === 7
  if (state === 'TIMING_COLLISION') {
    ctx.strokeStyle = pal.signalDead;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(wx - 9, wy - 9);
    ctx.lineTo(wx + 9, wy + 9);
    ctx.moveTo(wx + 9, wy - 9);
    ctx.lineTo(wx - 9, wy + 9);
    ctx.stroke();
  }

  // Crisp callout badge above W
  const wTag =
    coverCols === 0
      ? `W · 0列 (dA=${dA}, dB=${dB})`
      : state === 'TIMING_COLLISION'
      ? `W · 7列 定时线冲突`
      : state === 'DEAD_ZONE'
      ? `W · ${coverCols}列 死区 (dA=${dA}, dB=${dB})`
      : state === 'B' && coverCols >= 5
      ? `W'' · ${coverCols}列 (+${coverCols - 4} 免疫)`
      : state === 'B'
      ? `W' · ${coverCols}列 (dB=${dB})`
      : `W · ${coverCols}列 A球缘 (dA=${dA})`;

  ctx.font = `700 11.5px ${pal.fontMono}`;
  const tagW = ctx.measureText(wTag).width + 14;
  const tagH = 22;
  const tagX = Math.max(8, Math.min(cssW - tagW - 8, wx - tagW / 2));
  const preferAbove = wy - 18 - tagH >= 38;
  const tagY = preferAbove ? wy - 16 - tagH : wy + 16;

  ctx.fillStyle = pal.bgSurface;
  drawRoundedRect(ctx, tagX, tagY, tagW, tagH, 5);
  ctx.fill();
  ctx.lineWidth = 1.4;
  ctx.strokeStyle = activeColor;
  ctx.stroke();

  ctx.fillStyle = pal.inkPrimary;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(wTag, tagX + tagW / 2, tagY + tagH / 2 + 0.5);
  ctx.restore();

  // 9. Bottom compact legend bar
  const legY = cssH - 18;
  ctx.save();
  ctx.font = `500 11px ${pal.fontSans}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  const items = [
    { color: pal.signalA, label: 'B(C₁, t) 通道 A 球' },
    { color: pal.signalB, label: 'B(C₂, t) 通道 B 球' },
    { color: pal.signalDead, label: '两球外死区' },
    { color: pal.signalOver, label: '+2 列过遮免疫' },
  ];

  const widths = items.map((it) => 12 + ctx.measureText(it.label).width);
  const gap = 14;
  const totalLegW = widths.reduce((a, b) => a + b, 0) + gap * (items.length - 1);
  let lx = Math.max(12, (cssW - totalLegW) / 2);

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (lx + widths[i] > cssW - 8) break;
    ctx.fillStyle = it.color;
    ctx.fillRect(lx, legY - 4, 8, 8);
    ctx.fillStyle = pal.inkMuted;
    ctx.fillText(it.label, lx + 12, legY + 0.5);
    lx += widths[i] + gap;
  }
  ctx.restore();
}

/**
 * Build descriptive Chinese summary for `#sphere-state-summary`.
 */
function formatSphereSummary(solution, evalState) {
  const { t } = solution.profile;
  const { dA, dB, state, coverCols, marginRemaining } = evalState;

  if (state === 'A' && coverCols === 0) {
    return `当前点 W 位于 C₁ 纠错球内（d(W, C₁) = ${dA} B ≤ t = ${t} B，抗噪余量 ${marginRemaining} B），标准扫码器自动纠错还原为通道 A。`;
  }
  if (state === 'A') {
    return `遮挡 ${coverCols} 列时触发组仅部分翻转，点 W 退至 C₁ 球边缘（d(W, C₁) = ${dA} B ≤ t = ${t} B，余量 ${marginRemaining} B），继续推至 4 列即可完整跃入 C₂ 球。`;
  }
  if (state === 'B' && coverCols < 4) {
    return `遮挡 ${coverCols} 列时点 W 已提前进入 C₂ 纠错球边缘（d(W, C₂) = ${dB} B ≤ t = ${t} B，余量 ${marginRemaining} B），推至 4 列可达标准满余量 B 态。`;
  }
  if (state === 'B' && coverCols === 4) {
    const edgeLabel = ROTATION_EDGE_LABELS[solution.rotation] || '左缘';
    return `盖白${edgeLabel} 4 列后，触发组全员对齐 C₂，点 W' 精准跃迁至 C₂ 球内（d(W', C₂) = ${dB} B ≤ t = ${t} B，余量 ${marginRemaining} B），稳定译出通道 B。`;
  }
  if (state === 'B' && coverCols >= 5) {
    return `过遮 +${coverCols - 4} 列仍落在 forced_A 加固带（c=4..5）内，点 W'' 稳居 C₂ 纠错球（d(W'', C₂) = ${dB} B ≤ t = ${t} B，余量 ${marginRemaining} B），实现过遮零损耗免疫。`;
  }
  if (state === 'TIMING_COLLISION') {
    return `遮挡第 7 列已覆盖 ISO 18004 垂直定时线（c=6），扫码器采样网格同步失锁（尽管码字理论距 C₂ 为 ${dB} B）。`;
  }
  return `遮挡 ${coverCols} 列时触发组仅部分翻转，点 W 悬停于两纠错球之外的死区（dA = ${dA} B、dB = ${dB} B 均大于 t = ${t} B），RS 硬判决安全拒译。`;
}

/**
 * Initialize Section 2 Hamming sphere canvas and interactive codeword breakdown panel.
 */
export function initHammingViz() {
  const canvas = document.getElementById('hamming-sphere-canvas');
  const dminEl = document.getElementById('sphere-dmin');
  const radiusEl = document.getElementById('sphere-radius');
  const distC1El = document.getElementById('sphere-dist-c1');
  const distC2El = document.getElementById('sphere-dist-c2');
  const summaryEl = document.getElementById('sphere-state-summary');

  const breakdownEl = document.getElementById('codeword-breakdown');
  const clearBtn = document.getElementById('btn-clear-cw-highlight');
  const totalEl = document.getElementById('cw-count-total');

  const rowMap = new Map();
  if (breakdownEl) {
    for (const role of ROLES) {
      const btn = breakdownEl.querySelector(`.cw-row[data-cw-role="${role}"]`);
      rowMap.set(role, {
        btn,
        nameEl: btn ? btn.querySelector('.cw-name') : null,
        countEl: document.getElementById(`cw-count-${role}`),
        barEl: document.getElementById(`cw-bar-${role}`),
        metaEl: document.getElementById(`cw-meta-${role}`),
      });
    }
  }

  function updateReadoutsAndCanvas() {
    const { solution, evalState } = store.getState();
    if (!solution || !evalState) return;

    setText(dminEl, `${solution.profile.dMin} B`);
    setText(radiusEl, `${solution.profile.t} B`);
    setText(distC1El, `${evalState.dA} B`);
    setText(distC2El, `${evalState.dB} B`);
    setText(summaryEl, formatSphereSummary(solution, evalState));

    const trajectory = store.getTrajectoryStates();
    renderHammingSphereCanvas(canvas, solution, evalState, trajectory);
  }

  function updateCodewordBreakdown() {
    const { solution, highlightRole, showXray } = store.getState();
    if (!solution) return;

    const counts = solution.codewordCounts;
    const total = counts.total || solution.profile.totalCodewords;
    const sum = counts.shared + counts.groupA + counts.groupB + counts.trigger;

    const edgeLabel = ROTATION_EDGE_LABELS[solution.rotation] || '左缘';
    const trig = solution.codewords.triggerIndices;
    const trigSpan = trig.length > 0 ? `CW ${trig[0]}..${trig[trig.length - 1]}` : `${edgeLabel}触发组`;

    const metaCopy = {
      shared: `包含主体数据与共享校验字节（占比 ${((counts.shared / total) * 100).toFixed(1)}%），双态全程零误差。`,
      groupA: `写入 C₁ 值；含 ${counts.forcedA} B 强制 A 组（覆盖跨界及 c=4..5），实现 +2 列过遮零损耗免疫。`,
      groupB: `写入 C₂ 值；未遮挡时作为 A 态预设噪点，留出 ${solution.metrics.marginA} B 抗噪余量。`,
      trigger: `位于${edgeLabel} 4 列（${trigSpan}），盖白瞬间全员精准变为 C₂ 值，拉偏纠错球重心。`,
    };

    const triggerEntry = rowMap.get('trigger');
    if (triggerEntry?.nameEl) {
      setText(triggerEntry.nameEl, `触发组（${edgeLabel} 4 列翻面开关）`);
    }

    for (const role of ROLES) {
      const entry = rowMap.get(role);
      if (!entry) continue;
      const val = counts[role] ?? 0;
      const pct = total > 0 ? (val / total) * 100 : 0;

      setText(entry.countEl, `${val} B`);
      if (entry.barEl) {
        entry.barEl.style.width = `${pct.toFixed(1)}%`;
      }
      setText(entry.metaEl, metaCopy[role]);

      if (entry.btn) {
        const isActive = showXray && highlightRole === role;
        entry.btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      }
    }

    setText(totalEl, `${sum} / ${total} B（100% 闭环，无重复计数）`);
    if (clearBtn) {
      clearBtn.hidden = !(showXray && highlightRole);
    }
  }

  // Click linkage on codeword rows -> auto-enable Stage X-Ray & highlight role
  for (const role of ROLES) {
    const entry = rowMap.get(role);
    if (!entry?.btn) continue;
    entry.btn.addEventListener('click', () => {
      const { highlightRole, showXray } = store.getState();
      if (showXray && highlightRole === role) {
        store.setHighlightRole(null);
      } else {
        store.setHighlightRole(role);
      }
    });
  }

  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      store.setHighlightRole(null);
    });
  }

  // Re-render on store updates (solution, coverCols, theme, xray, highlight)
  store.subscribe(({ reason }) => {
    if (reason === 'solution' || reason === 'coverCols' || reason === 'theme') {
      updateReadoutsAndCanvas();
    }
    if (reason === 'solution' || reason === 'xray' || reason === 'highlight') {
      updateCodewordBreakdown();
    }
  });

  // Responsive HiDPI redraw on container resize
  if (canvas && typeof ResizeObserver !== 'undefined') {
    let rafId = 0;
    const ro = new ResizeObserver(() => {
      if (rafId) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        updateReadoutsAndCanvas();
      });
    });
    ro.observe(canvas);
  } else {
    window.addEventListener('resize', () => updateReadoutsAndCanvas(), { passive: true });
  }

  // Initial paint
  updateReadoutsAndCanvas();
  updateCodewordBreakdown();

  return {
    redraw: updateReadoutsAndCanvas,
  };
}
