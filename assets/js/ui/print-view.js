/**
 * Section 4 · A4 Fold-Tab Print Studio View
 *
 * Manages:
 * - Physical QR diameter slider (80..100 mm) & live millimeter geometry readouts
 * - Card title & subtitle inputs
 * - Real-time safe SVG preview (#print-card-preview) & print mount (#print-sheet-mount) sync
 *   strictly via DOMParser + importNode + replaceChildren (safe XML mount)
 * - window.print(), 300 DPI (2480 x 3508 px) PNG export, and 1:1 mm SVG export
 */

import { buildFoldCardSvg } from '../core/index.js';
import {
  mountSvgSafely,
  setText,
  showToast,
  store,
  triggerBlobDownload,
} from './state.js';

const A4_300DPI_W = 2480;
const A4_300DPI_H = 3508;

/**
 * Clamp physical QR diameter strictly into [80, 100] mm.
 */
function clampQrSizeMm(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 90;
  return Math.max(80, Math.min(100, Math.round(n)));
}

/**
 * Rasterize an A4 fold-card SVG string to a 300 DPI PNG Blob (2480 x 3508 px).
 */
function rasterizeA4SvgToPngBlob(svgStr) {
  return new Promise((resolve, reject) => {
    // Force explicit 300 DPI intrinsic pixel dimensions while preserving viewBox="0 0 210 297"
    const hiResSvg = svgStr.replace(
      /width="210mm"\s+height="297mm"/,
      `width="${A4_300DPI_W}" height="${A4_300DPI_H}"`
    );

    const svgBlob = new Blob([hiResSvg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    const img = new Image();

    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = A4_300DPI_W;
        canvas.height = A4_300DPI_H;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(url);
          reject(new Error('无法创建离屏 Canvas 上下文。'));
          return;
        }
        ctx.imageSmoothingEnabled = false;
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, A4_300DPI_W, A4_300DPI_H);
        ctx.drawImage(img, 0, 0, A4_300DPI_W, A4_300DPI_H);
        URL.revokeObjectURL(url);

        canvas.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error('300 DPI PNG 编码返回空结果。'));
        }, 'image/png');
      } catch (err) {
        URL.revokeObjectURL(url);
        reject(err);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('SVG 栅格化加载失败，建议改用矢量 SVG 或直接打印。'));
    };

    img.src = url;
  });
}

/**
 * Initialize Section 4 A4 Fold-Tab Print Studio.
 */
export function initPrintView() {
  const sizeSlider = document.getElementById('print-size-slider');
  const sizeReadout = document.getElementById('print-size-readout');
  const moduleMmEl = document.getElementById('print-module-mm');
  const marginMmEl = document.getElementById('print-margin-mm');

  const titleInput = document.getElementById('print-card-title');
  const subtitleInput = document.getElementById('print-card-subtitle');

  const btnPrintA4 = document.getElementById('btn-print-a4');
  const btnExportPng = document.getElementById('btn-export-print-png');
  const btnExportSvg = document.getElementById('btn-export-print-svg');

  const previewHost = document.getElementById('print-card-preview');
  const printMount = document.getElementById('print-sheet-mount');

  let latestSvgStr = '';
  let isExportingPng = false;

  function getCurrentParams() {
    const qrSizeMm = clampQrSizeMm(sizeSlider ? sizeSlider.value : 90);
    const title = (titleInput?.value || '').trim() || 'CoverFlip-QR 双态光学卡片';
    const subtitle = (subtitleInput?.value || '').trim();
    return { qrSizeMm, title, subtitle };
  }

  function renderPrintStudio() {
    const { solution } = store.getState();
    if (!solution) return;

    const { qrSizeMm, title, subtitle } = getCurrentParams();
    const modMm = qrSizeMm / solution.size;
    // Exact bottom buffer between trigger band end (r1 + 1) and bottom Finder Pattern start (size - 7)
    const bottomBufferMods = Math.max(
      0,
      solution.size - 7 - (solution.coverRectCanonical.r1 + 1)
    );
    const marginMm = bottomBufferMods * modMm;

    if (sizeSlider && Number(sizeSlider.value) !== qrSizeMm) {
      sizeSlider.value = String(qrSizeMm);
    }
    setText(sizeReadout, `${qrSizeMm} mm`);
    setText(moduleMmEl, `${modMm.toFixed(2)} mm`);
    setText(marginMmEl, `${marginMm.toFixed(2)} mm`);

    latestSvgStr = buildFoldCardSvg(solution, {
      qrSizeMm,
      title,
      subtitle,
      showUrlText: true,
    });

    let previewMounted = false;
    let printMounted = false;

    try {
      if (previewHost) {
        previewMounted = Boolean(mountSvgSafely(previewHost, latestSvgStr));
      }
      if (printMount) {
        printMounted = Boolean(mountSvgSafely(printMount, latestSvgStr));
      }
    } catch (err) {
      console.error('[CoverFlip-QR] Safe SVG mount failed:', err);
      showToast('A4 折耳卡 SVG 挂载失败，请刷新页面重试。', 'error');
    }

    store.updatePrintSnapshot({
      qrSizeMm,
      moduleMm: Number(modMm.toFixed(2)),
      marginMm: Number(marginMm.toFixed(2)),
      hasPreviewSvg: previewMounted,
      hasPrintSheetSvg: printMounted,
    });
  }

  /* ---- Event Bindings ---- */

  if (sizeSlider) {
    sizeSlider.addEventListener('input', renderPrintStudio);
  }
  if (titleInput) {
    titleInput.addEventListener('input', renderPrintStudio);
  }
  if (subtitleInput) {
    subtitleInput.addEventListener('input', renderPrintStudio);
  }

  if (btnPrintA4) {
    btnPrintA4.addEventListener('click', () => {
      renderPrintStudio();
      showToast('请在打印对话框中将缩放设为 100% 原始尺寸，关闭页眉页脚。', 'info', 3600);
      window.print();
    });
  }

  window.addEventListener('beforeprint', () => {
    renderPrintStudio();
  });

  if (btnExportSvg) {
    btnExportSvg.addEventListener('click', () => {
      renderPrintStudio();
      const { solution } = store.getState();
      if (!solution || !latestSvgStr) {
        showToast('暂无可导出的 A4 折耳卡。', 'warn');
        return;
      }
      const { qrSizeMm } = getCurrentParams();
      const blob = new Blob([latestSvgStr], { type: 'image/svg+xml;charset=utf-8' });
      const filename = `coverflip-a4-foldcard-${solution.profileId}-${qrSizeMm}mm.svg`;
      triggerBlobDownload(blob, filename);
      showToast(`已下载 1:1 毫米级 A4 打印 SVG（码径 ${qrSizeMm} mm）`, 'ok');
    });
  }

  if (btnExportPng) {
    btnExportPng.addEventListener('click', async () => {
      if (isExportingPng) return;
      renderPrintStudio();
      const { solution } = store.getState();
      if (!solution || !latestSvgStr) {
        showToast('暂无可导出的 A4 折耳卡。', 'warn');
        return;
      }

      isExportingPng = true;
      btnExportPng.disabled = true;
      try {
        const { qrSizeMm } = getCurrentParams();
        const blob = await rasterizeA4SvgToPngBlob(latestSvgStr);
        const filename = `coverflip-a4-foldcard-${solution.profileId}-${qrSizeMm}mm-300dpi.png`;
        triggerBlobDownload(blob, filename);
        showToast(`已导出 300 DPI A4 打印 PNG（2480×3508 px，码径 ${qrSizeMm} mm）`, 'ok');
      } catch (err) {
        console.error('[CoverFlip-QR] 300 DPI PNG export error:', err);
        showToast(err?.message || '300 DPI PNG 导出失败。', 'error', 4000);
      } finally {
        isExportingPng = false;
        btnExportPng.disabled = false;
      }
    });
  }

  // Re-sync whenever active stage solution updates
  store.subscribe(({ reason }) => {
    if (reason === 'solution') {
      renderPrintStudio();
    }
  });

  renderPrintStudio();

  return {
    render: renderPrintStudio,
  };
}
