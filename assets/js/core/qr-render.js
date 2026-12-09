/**
 * CoverFlip-QR Optical Renderer (Canvas + Pure SVG + A4 Fold-Tab Print Card)
 *
 * Optical invariant:
 * - In standard scan mode (showXray=false, showCoverGuide=false, showOverCoverZone=false),
 *   QR modules + quiet zone + virtual white cover strip are strictly pure #FFFFFF / #000000
 *   aligned to exact integer pixels with imageSmoothingEnabled = false (zero anti-aliasing).
 * - Pure SVG builders have zero DOM dependencies and work identically in Node & browsers.
 */

import { rotateRectCW } from './qr-spec.js';
import { evaluateCoveredState, MODULE_ROLE } from './solver.js';

export const ROLE_COLORS = Object.freeze({
  [MODULE_ROLE.FUNC]: '#64748b',
  [MODULE_ROLE.SHARED]: '#94a3b8',
  [MODULE_ROLE.GROUP_A]: '#1d4ed8',
  [MODULE_ROLE.GROUP_B]: '#10b981',
  [MODULE_ROLE.TRIGGER]: '#f59e0b',
  [MODULE_ROLE.REMAINDER]: '#8b5cf6',
});

const ROLE_NAME_TO_ID = Object.freeze({
  func: MODULE_ROLE.FUNC,
  shared: MODULE_ROLE.SHARED,
  groupA: MODULE_ROLE.GROUP_A,
  groupB: MODULE_ROLE.GROUP_B,
  trigger: MODULE_ROLE.TRIGGER,
  remainder: MODULE_ROLE.REMAINDER,
});

function normalizeHighlightRole(role) {
  if (role === null || role === undefined || role === '') return null;
  if (typeof role === 'number' && Number.isInteger(role) && role >= 0 && role <= 5) {
    return role;
  }
  if (typeof role === 'string' && Object.prototype.hasOwnProperty.call(ROLE_NAME_TO_ID, role)) {
    return ROLE_NAME_TO_ID[role];
  }
  return null;
}

function hexToRgba(hex, alpha) {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(3))})`;
}

function finiteNumberOr(val, fallback) {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') {
    return fallback;
  }
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

function escapeXml(str) {
  return String(str)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function estimateTextEm(str) {
  let em = 0;
  for (const ch of String(str)) {
    const code = ch.codePointAt(0);
    if (code >= 0x2e80) {
      em += 1.04;
    } else if (code === 0x20 || ch === '.' || ch === ',' || ch === ':' || ch === '·') {
      em += 0.38;
    } else {
      em += 0.62;
    }
  }
  return em;
}

/**
 * Compute the rotated +2 column over-cover extension band (canonical c=4..5, r=r0..r1).
 */
function getOverCoverBandRotated(solution) {
  const { r0, r1, c1 } = solution.coverRectCanonical;
  const overMax = solution.profile.overCoverMaxCol;
  if (overMax <= c1) return null;
  const bandCanonical = { r0, r1, c0: c1 + 1, c1: overMax };
  return rotateRectCW(bandCanonical, solution.size, solution.rotation);
}

/**
 * Compute the rotated virtual white strip rect extending from coverBoxRotated out to the edge of the quiet zone.
 */
function getExtendedStripInQuietZone(coverBoxRotated, size, quietZone, rotation) {
  if (!coverBoxRotated) return null;
  const x0 = quietZone + coverBoxRotated.c0;
  const y0 = quietZone + coverBoxRotated.r0;
  const w = coverBoxRotated.c1 - coverBoxRotated.c0 + 1;
  const h = coverBoxRotated.r1 - coverBoxRotated.r0 + 1;

  switch (rotation) {
    case 0: // left edge
      return { x: 0, y: y0, w: quietZone + coverBoxRotated.c1 + 1, h };
    case 90: // top edge
      return { x: x0, y: 0, w, h: quietZone + coverBoxRotated.r1 + 1 };
    case 180: // right edge
      return { x: x0, y: y0, w: (size - coverBoxRotated.c0) + quietZone, h };
    case 270: // bottom edge
      return { x: x0, y: y0, w, h: (size - coverBoxRotated.r0) + quietZone };
    default:
      return { x: x0, y: y0, w, h };
  }
}

/**
 * Render CoverFlip-QR onto an HTMLCanvasElement (or Canvas-compatible 2D mock) using strict integer pixel geometry.
 *
 * @param {HTMLCanvasElement} canvas
 * @param {object} solution - output from solveCoverFlip
 * @param {object} [options]
 * @param {number} [options.coverCols=0] - 0..7 virtual white cover columns
 * @param {number} [options.quietZone=4] - quiet zone modules (recommended >= 4)
 * @param {boolean} [options.showXray=false] - codeword role color overlay
 * @param {number} [options.xrayOpacity=0.45] - overlay alpha in [0..1]
 * @param {number|string|null} [options.highlightRole=null] - emphasize a specific role
 * @param {boolean} [options.showCoverGuide=false] - draw cover rectangle outline & outer ticks
 * @param {boolean} [options.showOverCoverZone=false] - highlight +2 col over-cover immunity band
 * @param {number|null} [options.modulePx=null] - explicit integer pixels per module (resizes canvas)
 * @param {number|null} [options.targetPx=null] - target canvas square pixels (resizes canvas to exact integer multiple)
 */
export function renderQrToCanvas(canvas, solution, options = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') {
    throw new TypeError('renderQrToCanvas 需要有效的 Canvas 元素。');
  }
  if (!solution || !solution.matrixW) {
    throw new TypeError('renderQrToCanvas 需要有效的 solution 对象。');
  }

  const {
    coverCols = 0,
    quietZone = 4,
    showXray = false,
    xrayOpacity = 0.45,
    highlightRole = null,
    showCoverGuide = false,
    showOverCoverZone = false,
    modulePx = null,
    targetPx = null,
  } = options;

  const qz = Math.max(0, Math.floor(finiteNumberOr(quietZone, 4)));
  const size = solution.size;
  const totalModules = size + 2 * qz;
  const modPxNum = finiteNumberOr(modulePx, NaN);
  const targetPxNum = finiteNumberOr(targetPx, NaN);

  let cellPx;
  if (Number.isFinite(modPxNum) && modPxNum >= 1) {
    cellPx = Math.floor(modPxNum);
    const dim = cellPx * totalModules;
    if (canvas.width !== dim) canvas.width = dim;
    if (canvas.height !== dim) canvas.height = dim;
  } else if (Number.isFinite(targetPxNum) && targetPxNum >= totalModules) {
    cellPx = Math.max(1, Math.floor(targetPxNum / totalModules));
    const dim = cellPx * totalModules;
    if (canvas.width !== dim) canvas.width = dim;
    if (canvas.height !== dim) canvas.height = dim;
  } else {
    const cw = Number.isFinite(canvas.width) ? canvas.width : 0;
    const ch = Number.isFinite(canvas.height) ? canvas.height : 0;
    const isHtmlDefault = cw === 300 && ch === 150;
    const baseDim = isHtmlDefault ? 0 : Math.min(cw, ch);
    if (baseDim < totalModules) {
      cellPx = Math.max(8, Math.floor(420 / totalModules));
      const dim = cellPx * totalModules;
      canvas.width = dim;
      canvas.height = dim;
    } else {
      cellPx = Math.max(1, Math.floor(baseDim / totalModules));
    }
  }

  const gridPx = cellPx * totalModules;
  const offsetX = Math.floor((canvas.width - gridPx) / 2);
  const offsetY = Math.floor((canvas.height - gridPx) / 2);

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('无法获取 Canvas 2D 渲染上下文。');
  }

  ctx.imageSmoothingEnabled = false;

  // 1. Strict pure-white background (canvas + quiet zone + light modules)
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // 2. Compute covered matrix (never mutates solution)
  const evalState = coverCols > 0 ? evaluateCoveredState(solution, coverCols) : null;
  const matrix = evalState ? evalState.matrixCovered : solution.matrixW;
  const coverBoxRotated = evalState ? evalState.coverBoxRotated : null;

  // 3. Draw dark modules strictly #000000 on integer grid
  ctx.fillStyle = '#000000';
  for (let r = 0; r < size; r++) {
    const rowOff = r * size;
    const py = offsetY + (qz + r) * cellPx;
    let c = 0;
    while (c < size) {
      if (matrix[rowOff + c] === 1) {
        const startC = c;
        while (c < size && matrix[rowOff + c] === 1) c++;
        ctx.fillRect(
          offsetX + (qz + startC) * cellPx,
          py,
          (c - startC) * cellPx,
          cellPx
        );
      } else {
        c++;
      }
    }
  }

  // 4. Explicit pure-white virtual cover strip extending into quiet zone
  if (coverBoxRotated) {
    const ext = getExtendedStripInQuietZone(coverBoxRotated, size, qz, solution.rotation);
    if (ext) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(
        offsetX + ext.x * cellPx,
        offsetY + ext.y * cellPx,
        ext.w * cellPx,
        ext.h * cellPx
      );
    }
  }

  // 5. Optional X-Ray codeword role overlay (never active in clean scan mode)
  if (showXray && solution.moduleRoles) {
    const hiRole = normalizeHighlightRole(highlightRole);
    const baseAlpha = Math.max(0.05, Math.min(0.9, finiteNumberOr(xrayOpacity, 0.45)));

    for (let r = 0; r < size; r++) {
      const rowOff = r * size;
      const py = offsetY + (qz + r) * cellPx;
      for (let c = 0; c < size; c++) {
        const role = solution.moduleRoles[rowOff + c];
        const hex = ROLE_COLORS[role] ?? '#94a3b8';
        let alpha = role === MODULE_ROLE.SHARED ? baseAlpha * 0.4 : baseAlpha;
        if (hiRole !== null) {
          alpha = role === hiRole ? Math.min(0.84, baseAlpha + 0.34) : baseAlpha * 0.16;
        }
        ctx.fillStyle = hexToRgba(hex, alpha);
        ctx.fillRect(offsetX + (qz + c) * cellPx, py, cellPx, cellPx);
      }
    }

    if (hiRole !== null && cellPx >= 4) {
      ctx.strokeStyle = ROLE_COLORS[hiRole] ?? '#1d4ed8';
      ctx.lineWidth = Math.max(1, Math.floor(cellPx / 6));
      for (let r = 0; r < size; r++) {
        const rowOff = r * size;
        const py = offsetY + (qz + r) * cellPx;
        for (let c = 0; c < size; c++) {
          if (solution.moduleRoles[rowOff + c] === hiRole) {
            ctx.strokeRect(
              offsetX + (qz + c) * cellPx + 0.5,
              py + 0.5,
              cellPx - 1,
              cellPx - 1
            );
          }
        }
      }
    }
  }

  // 6. Optional +2 col over-cover immunity zone band
  if (showOverCoverZone) {
    const overBand = getOverCoverBandRotated(solution);
    if (overBand) {
      ctx.save();
      ctx.fillStyle = 'rgba(16, 185, 129, 0.16)';
      ctx.strokeStyle = '#059669';
      ctx.lineWidth = Math.max(1, Math.floor(cellPx / 5));
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([4, 3]);
      const bx = offsetX + (qz + overBand.c0) * cellPx;
      const by = offsetY + (qz + overBand.r0) * cellPx;
      const bw = (overBand.c1 - overBand.c0 + 1) * cellPx;
      const bh = (overBand.r1 - overBand.r0 + 1) * cellPx;
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, bh - 1);
      ctx.restore();
    }
  }

  // 7. Optional cover guide frame
  if (showCoverGuide && solution.coverRectRotated) {
    const rect = solution.coverRectRotated;
    ctx.save();
    ctx.strokeStyle = '#d97706';
    ctx.lineWidth = Math.max(1, Math.floor(cellPx / 4));
    if (typeof ctx.setLineDash === 'function') ctx.setLineDash([5, 3]);
    const bx = offsetX + (qz + rect.c0) * cellPx;
    const by = offsetY + (qz + rect.r0) * cellPx;
    const bw = (rect.c1 - rect.c0 + 1) * cellPx;
    const bh = (rect.r1 - rect.r0 + 1) * cellPx;
    ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, bh - 1);

    // If virtual cover is active while guide/X-Ray is shown, show active strip edge
    if (coverBoxRotated) {
      ctx.strokeStyle = coverCols >= 7 ? '#be123c' : (coverCols >= 4 ? '#047857' : '#b45309');
      if (typeof ctx.setLineDash === 'function') ctx.setLineDash([]);
      const cx = offsetX + (qz + coverBoxRotated.c0) * cellPx;
      const cy = offsetY + (qz + coverBoxRotated.r0) * cellPx;
      const cw = (coverBoxRotated.c1 - coverBoxRotated.c0 + 1) * cellPx;
      const ch = (coverBoxRotated.r1 - coverBoxRotated.r0 + 1) * cellPx;
      ctx.strokeRect(cx + 0.5, cy + 0.5, cw - 1, ch - 1);
    }
    ctx.restore();
  }

  return {
    cellPx,
    offsetX,
    offsetY,
    quietZone: qz,
    totalModules,
    canvasWidth: canvas.width,
    canvasHeight: canvas.height,
    coverBoxRotated,
  };
}

/**
 * Build compact horizontal-run-merged SVG path string for all dark modules in a matrix.
 */
function buildDarkModulesPath(matrix, size, originX, originY, step) {
  const segs = [];
  for (let r = 0; r < size; r++) {
    const rowOff = r * size;
    const y = originY + r * step;
    let c = 0;
    while (c < size) {
      if (matrix[rowOff + c] === 1) {
        const startC = c;
        while (c < size && matrix[rowOff + c] === 1) c++;
        const x = originX + startC * step;
        const w = (c - startC) * step;
        segs.push(
          `M${Number(x.toFixed(4))} ${Number(y.toFixed(4))}h${Number(w.toFixed(4))}v${Number(step.toFixed(4))}h${Number((-w).toFixed(4))}Z`
        );
      } else {
        c++;
      }
    }
  }
  return segs.join('');
}

/**
 * Generate a standalone crisp SVG string for the QR code (standard scan mode or X-Ray mode).
 * Zero DOM dependencies.
 */
export function buildQrSvg(solution, options = {}) {
  if (!solution || !solution.matrixW) {
    throw new TypeError('buildQrSvg 需要有效的 solution 对象。');
  }

  const {
    coverCols = 0,
    quietZone = 4,
    moduleSize = 10,
    showXray = false,
    xrayOpacity = 0.45,
    highlightRole = null,
    showCoverGuide = false,
    showOverCoverZone = false,
    title = 'CoverFlip-QR',
  } = options;

  const qz = Math.max(0, Math.floor(finiteNumberOr(quietZone, 4)));
  const step = Math.max(1, Math.floor(finiteNumberOr(moduleSize, 10)));
  const size = solution.size;
  const totalModules = size + 2 * qz;
  const dim = totalModules * step;

  const evalState = coverCols > 0 ? evaluateCoveredState(solution, coverCols) : null;
  const matrix = evalState ? evalState.matrixCovered : solution.matrixW;
  const coverBoxRotated = evalState ? evalState.coverBoxRotated : null;

  const darkPath = buildDarkModulesPath(matrix, size, qz * step, qz * step, step);
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${dim}" height="${dim}" viewBox="0 0 ${dim} ${dim}" shape-rendering="crispEdges" role="img" aria-label="${escapeXml(title)}">`,
    `<title>${escapeXml(title)}</title>`,
    `<rect x="0" y="0" width="${dim}" height="${dim}" fill="#FFFFFF"/>`,
    `<path d="${darkPath}" fill="#000000"/>`,
  ];

  if (coverBoxRotated) {
    const ext = getExtendedStripInQuietZone(coverBoxRotated, size, qz, solution.rotation);
    if (ext) {
      parts.push(
        `<rect x="${ext.x * step}" y="${ext.y * step}" width="${ext.w * step}" height="${ext.h * step}" fill="#FFFFFF"/>`
      );
    }
  }

  if (showXray && solution.moduleRoles) {
    const hiRole = normalizeHighlightRole(highlightRole);
    const baseAlpha = Math.max(0.05, Math.min(0.9, finiteNumberOr(xrayOpacity, 0.45)));
    parts.push('<g data-layer="xray">');
    for (let r = 0; r < size; r++) {
      const rowOff = r * size;
      const y = (qz + r) * step;
      for (let c = 0; c < size; c++) {
        const role = solution.moduleRoles[rowOff + c];
        const hex = ROLE_COLORS[role] ?? '#94a3b8';
        let alpha = role === MODULE_ROLE.SHARED ? baseAlpha * 0.4 : baseAlpha;
        if (hiRole !== null) {
          alpha = role === hiRole ? Math.min(0.84, baseAlpha + 0.34) : baseAlpha * 0.16;
        }
        parts.push(
          `<rect x="${(qz + c) * step}" y="${y}" width="${step}" height="${step}" fill="${hex}" fill-opacity="${alpha.toFixed(3)}"/>`
        );
      }
    }
    parts.push('</g>');
  }

  if (showOverCoverZone) {
    const overBand = getOverCoverBandRotated(solution);
    if (overBand) {
      parts.push(
        `<rect data-layer="over-cover-zone" x="${(qz + overBand.c0) * step}" y="${(qz + overBand.r0) * step}" width="${(overBand.c1 - overBand.c0 + 1) * step}" height="${(overBand.r1 - overBand.r0 + 1) * step}" fill="#10b981" fill-opacity="0.16" stroke="#059669" stroke-width="1.5" stroke-dasharray="4 3"/>`
      );
    }
  }

  if (showCoverGuide && solution.coverRectRotated) {
    const rect = solution.coverRectRotated;
    parts.push(
      `<rect data-layer="cover-guide" x="${(qz + rect.c0) * step}" y="${(qz + rect.r0) * step}" width="${(rect.c1 - rect.c0 + 1) * step}" height="${(rect.r1 - rect.r0 + 1) * step}" fill="none" stroke="#d97706" stroke-width="2" stroke-dasharray="5 3"/>`
    );
  }

  parts.push('</svg>');
  return parts.join('\n');
}

/**
 * Generate an exact-millimeter A4 (210mm x 297mm) printable fold-tab card SVG.
 * Features:
 * - Configurable QR size in 80..100 mm (default 90 mm) for reliable matte-paper scanning
 * - Pure blank #FFFFFF left fold-over flap sized strictly between top & bottom Finder Patterns
 *   (prevents finder collision while covering c=0..4.8 inside the +2 col over-cover immunity band)
 * - Outer alignment ticks strictly outside the 4-module quiet zone (zero intrusion into QR optical field)
 */
export function buildFoldCardSvg(solution, options = {}) {
  if (!solution || !solution.matrixWCanonical) {
    throw new TypeError('buildFoldCardSvg 需要有效的 solution 对象。');
  }

  const rawMm = finiteNumberOr(options.qrSizeMm, 90);
  const qrSizeMm = Math.min(100, Math.max(80, rawMm));
  const cardTitle = options.title || 'CoverFlip-QR · A4 折耳光学双态卡';
  const cardSubtitle = options.subtitle ? String(options.subtitle) : '';
  const showUrlText = options.showUrlText !== false;

  const pageW = 210;
  const pageH = 297;
  const size = solution.size;
  const modMm = qrSizeMm / size;
  const qz = 4;
  const qzMm = qz * modMm;

  // Position QR with room on the left for the fold-over white flap
  const qrX = 76;
  const qrY = 48;
  const qzLeft = qrX - qzMm;
  const qzRight = qrX + qrSizeMm + qzMm;
  const qzTop = qrY - qzMm;
  const qzBot = qrY + qrSizeMm + qzMm;

  // Fold crease strictly 4 mm outside left quiet zone
  const hingeX = qzLeft - 4;
  // Folded right edge targets col 4.8 (full c=0..3 + safe middle of +2 over-cover band c=4..5, clear of timing c=6)
  const targetLandX = qrX + 4.8 * modMm;
  const tabWidthMm = targetLandX - hingeX;
  const tabLeftX = hingeX - tabWidthMm;
  const foldLabelX = hingeX - 2.0;

  // Tab vertical span starts cleanly at r0 (clears r=8 Format Info Copy 1 center line by >= 0.5*modMm)
  // and ends at r1+1.35 (covers r0..r1 completely while staying 0.65*modMm clear of bottom finder r=size-7)
  const { r0, r1 } = solution.coverRectCanonical;
  const tabTopY = qrY + r0 * modMm;
  const tabBotY = qrY + (r1 + 1.35) * modMm;
  const tabHeightMm = tabBotY - tabTopY;

  // Outer card frame (to the right of hingeX)
  const cardTopY = qzTop - 10;
  const cardBotY = qzBot + 14;
  const cardRightX = qzRight + 12;
  const rightLabelX = cardRightX - 2.0;

  const fmt = (n) => Number(n.toFixed(3));
  const darkPath = buildDarkModulesPath(solution.matrixWCanonical, size, qrX, qrY, modMm);

  // Outer-margin alignment tick x/y coordinates (all strictly outside quiet zone)
  const xCol0 = qrX;
  const xCol4 = qrX + 4 * modMm;
  const xCol6 = qrX + 6 * modMm;
  const yRowStart = qrY + r0 * modMm;
  const yRowEnd = qrY + (r1 + 1) * modMm;

  const rawProfileLabel = String(solution.profile.shortLabel);
  const profileLabel = escapeXml(rawProfileLabel);

  const headerSubRaw = `${cardSubtitle ? `${cardSubtitle} · ` : ''}100% 实际尺寸打印（关闭缩放） · 规格 ${rawProfileLabel} · 码径 ${fmt(qrSizeMm)} mm · 单格 ${fmt(modMm)} mm · Mask ${solution.mask}`;
  const headerSubFontSize = Math.min(
    2.95,
    Math.max(1.4, Number((182 / Math.max(1, estimateTextEm(headerSubRaw))).toFixed(2)))
  );
  const headerSubStyleAttr = headerSubFontSize < 2.95 ? ` style="font-size:${headerSubFontSize}px;"` : '';

  const renderFooterUrlText = (label, url, color, ySingle, yTwoLine, useTwoLines) => {
    if (!useTwoLines) {
      return `  <text x="22" y="${ySingle}" class="cf-a4-mono" style="fill:${color};">${escapeXml(label)} ${escapeXml(url)}</text>`;
    }
    const splitAt = Math.ceil(url.length / 2);
    const part1 = url.slice(0, splitAt);
    const part2 = url.slice(splitAt);
    const fontSize = Math.min(2.65, Math.max(1.8, Number((140 / Math.max(1, splitAt * 0.62)).toFixed(2))));
    const lineGap = Number((fontSize * 1.38).toFixed(2));
    return (
      `  <text x="22" y="${yTwoLine}" class="cf-a4-mono" style="fill:${color};font-size:${fontSize}px;">` +
      `<tspan x="22" dy="0">${escapeXml(label)} ${escapeXml(part1)}</tspan>` +
      `<tspan x="26" dy="${lineGap}">${escapeXml(part2)}</tspan>` +
      `</text>`
    );
  };

  const lines = [
    `<svg xmlns="http://www.w3.org/2000/svg" data-card="a4-fold" width="${pageW}mm" height="${pageH}mm" viewBox="0 0 ${pageW} ${pageH}" role="img" aria-label="${escapeXml(cardTitle)}">`,
    `<title>${escapeXml(cardTitle)}</title>`,
    `<defs>`,
    `  <style>`,
    `    svg[data-card="a4-fold"] .cf-a4-title { font: 700 5.6px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; fill: #0f172a; }`,
    `    svg[data-card="a4-fold"] .cf-a4-sub { font: 400 2.95px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; fill: #475569; }`,
    `    svg[data-card="a4-fold"] .cf-a4-fold-note { font: 400 2.55px -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; fill: #475569; }`,
    `    svg[data-card="a4-fold"] .cf-a4-mono { font: 500 2.9px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; fill: #1e293b; }`,
    `    svg[data-card="a4-fold"] .cf-a4-tick-lbl { font: 600 2.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; fill: #334155; }`,
    `    svg[data-card="a4-fold"] .cf-a4-side-lbl { font: 600 1.75px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; fill: #334155; }`,
    `    svg[data-card="a4-fold"] .cf-a4-warn-lbl { font: 700 2.5px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; fill: #be123c; }`,
    `    svg[data-card="a4-fold"] .cf-a4-cut { fill: none; stroke: #0f172a; stroke-width: 0.35; }`,
    `    svg[data-card="a4-fold"] .cf-a4-fold { fill: none; stroke: #1d4ed8; stroke-width: 0.45; stroke-dasharray: 2.2 1.4; }`,
    `    svg[data-card="a4-fold"] .cf-a4-tick { stroke: #475569; stroke-width: 0.3; }`,
    `    svg[data-card="a4-fold"] .cf-a4-tick-warn { stroke: #be123c; stroke-width: 0.38; }`,
    `  </style>`,
    `</defs>`,

    // Full A4 pure white sheet background
    `<rect x="0" y="0" width="${pageW}" height="${pageH}" fill="#FFFFFF"/>`,

    // Page header (outside card cut frame)
    `<text x="16" y="15" class="cf-a4-title">${escapeXml(cardTitle)}</text>`,
    `<text x="16" y="20.5" data-role="header-subtitle" class="cf-a4-sub"${headerSubStyleAttr}>${escapeXml(headerSubRaw)}</text>`,
    `<line x1="16" y1="23.5" x2="194" y2="23.5" stroke="#cbd5e1" stroke-width="0.25"/>`,

    // Card outer cut outline + seamless left fold-over white flap (interior of flap is 100% blank #FFFFFF)
    `<path data-layer="cut-outline" class="cf-a4-cut" d="M ${fmt(hingeX)} ${fmt(cardTopY)} H ${fmt(cardRightX)} V ${fmt(cardBotY)} H ${fmt(hingeX)} V ${fmt(tabBotY)} H ${fmt(tabLeftX)} V ${fmt(tabTopY)} H ${fmt(hingeX)} Z"/>`,

    // Vertical fold crease line along hingeX (strictly outside 4-module quiet zone)
    `<line data-layer="fold-crease" class="cf-a4-fold" x1="${fmt(hingeX)}" y1="${fmt(tabTopY)}" x2="${fmt(hingeX)}" y2="${fmt(tabBotY)}"/>`,

    // Pure white optical quiet zone + crisp black QR matrix (ZERO lines/text/guides inside!)
    `<rect data-layer="quiet-zone" x="${fmt(qzLeft)}" y="${fmt(qzTop)}" width="${fmt(qrSizeMm + 2 * qzMm)}" height="${fmt(qrSizeMm + 2 * qzMm)}" fill="#FFFFFF"/>`,
    `<path data-layer="qr-modules" d="${darkPath}" fill="#000000" shape-rendering="crispEdges"/>`,

    // Fold instructions placed OUTSIDE the fold tab and strictly to the left of hingeX - 1.5
    `<g data-layer="fold-instructions">`,
    `  <text x="${fmt(foldLabelX)}" y="${fmt(tabTopY - 2.6)}" text-anchor="end" class="cf-a4-tick-lbl">◀ 空白折耳（沿实线剪下）</text>`,
    `  <text x="${fmt(foldLabelX)}" y="${fmt(tabBotY + 4.2)}" text-anchor="end" class="cf-a4-tick-lbl">宽 ${tabWidthMm.toFixed(1)} × 高 ${tabHeightMm.toFixed(1)} mm</text>`,
    `  <text x="${fmt(foldLabelX)}" y="${fmt(tabBotY + 7.8)}" text-anchor="end" class="cf-a4-fold-note">沿蓝虚线向右 180° 对折压平</text>`,
    `  <text x="${fmt(foldLabelX)}" y="${fmt(tabBotY + 11.2)}" text-anchor="end" class="cf-a4-fold-note">自动避开定位块与格式区</text>`,
    `</g>`,

    // Outer alignment ticks STRICTLY outside the 4-module quiet zone
    `<g data-layer="outer-alignment-ticks">`,
    // Top outer ticks (c=0, c=4, c=6 timing limit)
    `  <line class="cf-a4-tick" x1="${fmt(xCol0)}" y1="${fmt(qzTop - 4.8)}" x2="${fmt(xCol0)}" y2="${fmt(qzTop - 1.4)}"/>`,
    `  <line class="cf-a4-tick" x1="${fmt(xCol4)}" y1="${fmt(qzTop - 4.8)}" x2="${fmt(xCol4)}" y2="${fmt(qzTop - 1.4)}"/>`,
    `  <line class="cf-a4-tick-warn" x1="${fmt(xCol6)}" y1="${fmt(qzTop - 5.6)}" x2="${fmt(xCol6)}" y2="${fmt(qzTop - 1.4)}"/>`,
    `  <text x="${fmt(xCol0 - 1.2)}" y="${fmt(qzTop - 5.8)}" class="cf-a4-tick-lbl">c0</text>`,
    `  <text x="${fmt(xCol4 - 1.2)}" y="${fmt(qzTop - 5.8)}" class="cf-a4-tick-lbl">c4(B)</text>`,
    `  <text x="${fmt(xCol6 + 1.0)}" y="${fmt(qzTop - 5.8)}" class="cf-a4-warn-lbl">c6 定时线禁触</text>`,
    // Bottom outer ticks
    `  <line class="cf-a4-tick" x1="${fmt(xCol0)}" y1="${fmt(qzBot + 1.4)}" x2="${fmt(xCol0)}" y2="${fmt(qzBot + 4.8)}"/>`,
    `  <line class="cf-a4-tick" x1="${fmt(xCol4)}" y1="${fmt(qzBot + 1.4)}" x2="${fmt(xCol4)}" y2="${fmt(qzBot + 4.8)}"/>`,
    `  <line class="cf-a4-tick-warn" x1="${fmt(xCol6)}" y1="${fmt(qzBot + 1.4)}" x2="${fmt(xCol6)}" y2="${fmt(qzBot + 5.6)}"/>`,
    `  <text x="${fmt(xCol0)}" y="${fmt(qzBot + 8.4)}" class="cf-a4-tick-lbl">目标遮区 c=0..3 · 过遮免疫至 c=5 · 禁触 c=6</text>`,
    // Right outer ticks (safe trigger row span r0..r1; kept strictly inside cardRightX - 1.5 mm)
    `  <line class="cf-a4-tick" x1="${fmt(qzRight + 1.0)}" y1="${fmt(yRowStart)}" x2="${fmt(qzRight + 2.4)}" y2="${fmt(yRowStart)}"/>`,
    `  <line class="cf-a4-tick" x1="${fmt(qzRight + 1.0)}" y1="${fmt(yRowEnd)}" x2="${fmt(qzRight + 2.4)}" y2="${fmt(yRowEnd)}"/>`,
    `  <line class="cf-a4-tick" x1="${fmt(qzRight + 1.8)}" y1="${fmt(yRowStart)}" x2="${fmt(qzRight + 1.8)}" y2="${fmt(yRowEnd)}"/>`,
    `  <text x="${fmt(rightLabelX)}" y="${fmt((yRowStart + yRowEnd) / 2 - 0.8)}" text-anchor="end" class="cf-a4-side-lbl">r${r0}..r${r1}</text>`,
    `  <text x="${fmt(rightLabelX)}" y="${fmt((yRowStart + yRowEnd) / 2 + 2.0)}" text-anchor="end" class="cf-a4-side-lbl">安全带</text>`,
    `</g>`,

    // Bottom specification & physical usage panel (y = 186..280 mm)
    `<g data-layer="card-footer">`,
    `  <rect x="16" y="186" width="178" height="94" rx="2" fill="#f8fafc" stroke="#cbd5e1" stroke-width="0.3"/>`,
    `  <text x="22" y="194" class="cf-a4-title" style="font-size:4px;">裁切折叠与实体扫码说明</text>`,
    `  <text x="22" y="201" class="cf-a4-sub">1. 使用普通漫反射 A4 哑光白纸（建议 100–160g 防透印），按 100% 原始比例打印，勿勾选缩放。</text>`,
    `  <text x="22" y="207" class="cf-a4-sub">2. 沿外侧黑色实线剪下整张卡片与左侧空白折耳；折耳内部已留纯白，切勿涂写。</text>`,
    `  <text x="22" y="213" class="cf-a4-sub">3. 沿左侧蓝色虚线将折耳向右 180° 对折压平：自然避开定位块与 r=8 格式区，覆盖 c=0..4.8（含 +2 列过遮缓冲）。</text>`,
    `  <text x="22" y="219" class="cf-a4-sub">4. 扫码操作（防瞬时抢扫）：先完全展开（通道 A）或完全合盖压平（通道 B）静止后再举起手机扫码，勿边推纸边对焦。</text>`,
    `  <line x1="22" y1="225" x2="188" y2="225" stroke="#e2e8f0" stroke-width="0.25"/>`,
    `  <text x="22" y="232" class="cf-a4-mono">规格：${profileLabel} | RS(${solution.profile.totalCodewords}, ${solution.profile.dataCodewords}) | t=${solution.profile.t} | 切分 ${solution.profile.split.a}/${solution.profile.split.b}/${solution.profile.split.r} | 过遮免疫：c=0..${solution.profile.overCoverMaxCol}</text>`,
    `  <text x="22" y="238.5" class="cf-a4-mono">Mask：${solution.mask}（已避开高危格式码 M:6 / L:4,6） | Penalty A/B：${solution.penaltyA} / ${solution.penaltyB} | 余量 A/B：${solution.metrics.marginA} B / ${solution.metrics.marginB} B</text>`,
    `  <text x="22" y="245" class="cf-a4-mono">距离校验：W(dA=${solution.metrics.dW_C1}, dB=${solution.metrics.dW_C2}) · W'(c=0..3: dA=${solution.metrics.dW1_C1}, dB=${solution.metrics.dW1_C2}) · W''(c=0..5: dA=${solution.metrics.dW2_C1}, dB=${solution.metrics.dW2_C2})</text>`,
  ];

  if (showUrlText) {
    const useTwoLines = Math.max(solution.urlA.length, solution.urlB.length) > 72;
    lines.push(
      renderFooterUrlText('[通道 A · 展开]', solution.urlA, '#1d4ed8', 254, 251.5, useTwoLines),
      renderFooterUrlText('[通道 B · 合盖]', solution.urlB, '#047857', 261, 260, useTwoLines)
    );
  }

  lines.push(
    `  <text x="22" y="272.5" class="cf-a4-sub">光学提醒：请置于均匀漫射光下平放扫码，避免斜向硬光在折耳右缘投下阴影；屏幕端演示请直接使用网页虚拟纯白滑块。</text>`,
    `</g>`,
    `</svg>`
  );

  return lines.join('\n');
}
