/**
 * Section 3 · Custom Generator Workshop View
 *
 * Manages:
 * - Real-time dual-input validation (inspectUrlPairDiff) and < 1 ms local solving (solveCoverFlip)
 * - One-click valid pairing generator (#btn-auto-pair) & clickable suggestion pills
 * - Profile, 4-direction rotation, forceCrossBorderDark, and anchor length controls
 * - Live A / B preview canvas (strictly pure #FFFFFF/#000000, quietZone = 6)
 * - 4 real-time metrics, final URL readouts, Send-to-Stage push, PNG & SVG export
 * - Pure DOM construction without raw HTML injection
 */

import {
  PROFILES,
  PROFILE_ORDER,
  buildQrSvg,
  inspectUrlPairDiff,
  renderQrToCanvas,
  solveCoverFlip,
} from '../core/index.js';
import {
  DEFAULT_QUIET_ZONE,
  setText,
  showToast,
  store,
  triggerBlobDownload,
} from './state.js';

const DIFF_TYPE_LABELS = Object.freeze({
  'same-high-nibble': '同高 4 位单字符差分',
  'same-low-nibble': '同低 4 位单字符差分',
  'adjacent-nibble-pair': '相邻双字符半字节对齐差分',
  'single-byte-diff': '单字节差分',
});

/**
 * Initialize Section 3 Custom Generator Workshop.
 */
export function initWorkshopView() {
  const form = document.getElementById('workshop-form');
  const prefixAInput = document.getElementById('workshop-prefix-a');
  const prefixBInput = document.getElementById('workshop-prefix-b');
  const lenAEl = document.getElementById('workshop-len-a');
  const lenBEl = document.getElementById('workshop-len-b');
  const btnAutoPair = document.getElementById('btn-auto-pair');

  const validationBox = document.getElementById('workshop-validation-box');
  const validationMsg = document.getElementById('workshop-validation-msg');
  const suggestionsBox = document.getElementById('workshop-suggestions');

  const profileRadios = Array.from(
    document.querySelectorAll('#workshop-profile-group input[name="workshop-profile"]')
  );
  const rotationRadios = Array.from(
    document.querySelectorAll('#workshop-rotation-group input[name="workshop-rotation"]')
  );
  const forceCrossBorderCheckbox = document.getElementById('workshop-force-cross-border');
  const anchorLenInput = document.getElementById('workshop-anchor-len');
  const anchorHintEl = document.getElementById('workshop-anchor-hint');

  const previewStateButtons = Array.from(
    document.querySelectorAll('#workshop-preview-state [data-ws-preview]')
  );
  const previewCanvas = document.getElementById('workshop-qr-canvas');

  const metricTimeEl = document.getElementById('ws-metric-time');
  const metricMaskEl = document.getElementById('ws-metric-mask');
  const metricMarginEl = document.getElementById('ws-metric-margin');
  const metricWeightCell = document.getElementById('ws-metric-weight-cell');
  const metricWeightEl = document.getElementById('ws-metric-weight');

  const finalUrlAEl = document.getElementById('ws-final-url-a');
  const finalUrlBEl = document.getElementById('ws-final-url-b');

  const btnSendToStage = document.getElementById('btn-send-to-stage');
  const btnDownloadPng = document.getElementById('btn-download-png');
  const btnDownloadSvg = document.getElementById('btn-download-svg');

  let previewState = 'A'; // 'A' | 'B'
  let currentSolution = null;
  let lastProfileId = getSelectedProfileId();

  function getSelectedProfileId() {
    const checked = profileRadios.find((r) => r.checked);
    return checked ? checked.value : 'v4-l-4col';
  }

  function setSelectedProfileId(profileId) {
    for (const radio of profileRadios) {
      radio.checked = radio.value === profileId;
    }
    const nextProfile = PROFILES[profileId];
    const prevProfile = PROFILES[lastProfileId];
    if (nextProfile && anchorLenInput) {
      const curL = Number(anchorLenInput.value);
      if (
        !Number.isInteger(curL) ||
        curL < nextProfile.minAnchorLen ||
        (prevProfile && curL === prevProfile.minAnchorLen)
      ) {
        anchorLenInput.value = String(nextProfile.minAnchorLen);
      }
      anchorLenInput.min = String(nextProfile.minAnchorLen);
    }
    lastProfileId = profileId;
  }

  function getSelectedRotation() {
    const checked = rotationRadios.find((r) => r.checked);
    return checked ? Number(checked.value) : 0;
  }

  function findNextCapacityProfileId(currentProfileId, prefixLen, anchorLen) {
    const idx = PROFILE_ORDER.indexOf(currentProfileId);
    if (idx < 0) return null;
    for (let i = idx + 1; i < PROFILE_ORDER.length; i++) {
      const pid = PROFILE_ORDER[i];
      const p = PROFILES[pid];
      if (!p) continue;
      const effectiveAnchor = Math.max(anchorLen, p.minAnchorLen);
      if (prefixLen <= p.maxPrefixLen && prefixLen + effectiveAnchor <= p.maxPayloadBytes) {
        return pid;
      }
    }
    return null;
  }

  function setActionButtonsEnabled(enabled) {
    if (btnSendToStage) btnSendToStage.disabled = !enabled;
    if (btnDownloadPng) btnDownloadPng.disabled = !enabled;
    if (btnDownloadSvg) btnDownloadSvg.disabled = !enabled;
    for (const btn of previewStateButtons) {
      btn.disabled = !enabled;
    }
  }

  function clearWorkshopCanvas() {
    if (!previewCanvas) return;
    const ctx = previewCanvas.getContext('2d');
    if (!ctx) return;
    const w = previewCanvas.width || 440;
    const h = previewCanvas.height || 440;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#64748b';
    ctx.font = `600 ${Math.max(14, Math.round(w * 0.042))}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('等待合法双链输入', w / 2, h / 2);
    ctx.restore();
    previewCanvas.dataset.empty = 'true';
  }

  function clearMetricsAndUrls() {
    setText(metricTimeEl, '-- ms');
    setText(metricMaskEl, '--');
    setText(metricMarginEl, '--');
    setText(metricWeightEl, '--');
    if (metricWeightCell) metricWeightCell.dataset.warn = 'false';
    setText(finalUrlAEl, '--');
    setText(finalUrlBEl, '--');
    clearWorkshopCanvas();
  }

  /**
   * Populate clickable `.suggestion-btn` pills safely via createElement.
   */
  function renderSuggestions(suggestions = [], recommendedProfileId = null, currentProfileId = null) {
    if (!suggestionsBox) return;
    const frag = document.createDocumentFragment();
    let count = 0;

    if (
      recommendedProfileId &&
      recommendedProfileId !== currentProfileId &&
      PROFILES[recommendedProfileId]
    ) {
      const switchBtn = document.createElement('button');
      switchBtn.type = 'button';
      switchBtn.className = 'suggestion-btn';
      switchBtn.textContent = `切换至 ${PROFILES[recommendedProfileId].shortLabel}`;
      switchBtn.addEventListener('click', () => {
        setSelectedProfileId(recommendedProfileId);
        recomputeWorkshop();
      });
      frag.appendChild(switchBtn);
      count++;
    }

    for (const s of suggestions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'suggestion-btn';
      const weightText = s.minTriggerWeight != null ? ` · 权重≥${s.minTriggerWeight}` : '';
      btn.textContent = `${s.label}${weightText}`;
      btn.title = s.prefixB;
      btn.addEventListener('click', () => {
        if (prefixBInput) {
          prefixBInput.value = s.prefixB;
        }
        recomputeWorkshop();
      });
      frag.appendChild(btn);
      count++;
    }

    suggestionsBox.replaceChildren(frag);
    suggestionsBox.hidden = count === 0;
  }

  function renderWorkshopCanvas() {
    if (!previewCanvas || !currentSolution) return;
    const coverCols = previewState === 'B' ? 4 : 0;
    renderQrToCanvas(previewCanvas, currentSolution, {
      coverCols,
      quietZone: DEFAULT_QUIET_ZONE,
      showXray: false,
      showCoverGuide: false,
      showOverCoverZone: false,
      targetPx: 450,
    });
    previewCanvas.dataset.empty = 'false';
  }

  function syncPreviewToggleButtons() {
    for (const btn of previewStateButtons) {
      const mode = btn.dataset.wsPreview;
      btn.setAttribute('aria-pressed', mode === previewState ? 'true' : 'false');
    }
  }

  function setValidation(status, message, suggestions = [], recommendedProfileId = null, currentProfileId = null) {
    if (validationBox) validationBox.dataset.status = status;
    setText(validationMsg, message);
    renderSuggestions(suggestions, recommendedProfileId, currentProfileId);
  }

  /**
   * Validate inputs and run real-time CoverFlip-QR solver (< 1 ms).
   */
  function recomputeWorkshop() {
    const prefixA = prefixAInput ? prefixAInput.value : '';
    const prefixB = prefixBInput ? prefixBInput.value : '';
    const profileId = getSelectedProfileId();
    const profile = PROFILES[profileId] || PROFILES['v4-l-4col'];
    const rotation = getSelectedRotation();
    const forceCrossBorderDark = Boolean(forceCrossBorderCheckbox?.checked);

    setText(lenAEl, `${prefixA.length} / ${profile.maxPrefixLen} B`);
    setText(lenBEl, `${prefixB.length} / ${profile.maxPrefixLen} B`);

    const maxAnchorAllowed = Math.max(
      profile.minAnchorLen,
      profile.maxPayloadBytes - prefixA.length
    );
    if (anchorLenInput) {
      anchorLenInput.min = String(profile.minAnchorLen);
      anchorLenInput.max = String(Math.max(profile.minAnchorLen, maxAnchorAllowed));
    }
    setText(
      anchorHintEl,
      prefixA.length <= profile.maxPrefixLen
        ? `建议 ≥ ${profile.minAnchorLen}（当前上限 ${maxAnchorAllowed}）`
        : `下限 ≥ ${profile.minAnchorLen}`
    );

    const inspection = inspectUrlPairDiff(prefixA, prefixB, profileId);
    if (!inspection.ok) {
      currentSolution = null;
      setActionButtonsEnabled(false);
      clearMetricsAndUrls();
      setValidation(
        'error',
        inspection.error || '输入不满足 1 字节差分约束。',
        inspection.suggestions || [],
        inspection.code === 'CAPACITY_EXCEEDED' ? inspection.recommendedProfileId : null,
        profileId
      );
      store.updateWorkshopSnapshot({
        valid: false,
        profileId,
        rotation,
        previewState,
        solveMs: null,
        urlA: null,
        urlB: null,
      });
      return;
    }

    const rawAnchorVal = anchorLenInput ? Number(String(anchorLenInput.value).trim()) : profile.minAnchorLen;
    if (!Number.isInteger(rawAnchorVal) || rawAnchorVal < profile.minAnchorLen) {
      currentSolution = null;
      setActionButtonsEnabled(false);
      clearMetricsAndUrls();
      setValidation(
        'error',
        `锚点长度 L 必须为不小于 ${profile.minAnchorLen} 的整数（${profile.shortLabel} 满秩下限）。`
      );
      store.updateWorkshopSnapshot({
        valid: false,
        profileId,
        rotation,
        previewState,
        solveMs: null,
        urlA: null,
        urlB: null,
      });
      return;
    }

    if (prefixA.length + rawAnchorVal > profile.maxPayloadBytes) {
      currentSolution = null;
      setActionButtonsEnabled(false);
      clearMetricsAndUrls();
      const nextCapacityProfileId = findNextCapacityProfileId(
        profileId,
        prefixA.length,
        rawAnchorVal
      );
      setValidation(
        'error',
        `前缀（${prefixA.length} B）+ 锚点（${rawAnchorVal} B）= ${prefixA.length + rawAnchorVal} B，超出 ${profile.shortLabel} 净容量 ${profile.maxPayloadBytes} B。请调小锚点长度或升级规格档。`,
        [],
        nextCapacityProfileId,
        profileId
      );
      store.updateWorkshopSnapshot({
        valid: false,
        profileId,
        rotation,
        previewState,
        solveMs: null,
        urlA: null,
        urlB: null,
      });
      return;
    }

    try {
      const sol = solveCoverFlip({
        prefixA,
        prefixB,
        profileId,
        anchorLen: rawAnchorVal,
        rotation,
        forceCrossBorderDark,
      });
      currentSolution = sol;
      setActionButtonsEnabled(true);

      // Update 4 metrics
      setText(metricTimeEl, `${sol.solveMs.toFixed(2)} ms`);
      setText(metricMaskEl, `Mask ${sol.mask} · 罚分 ${sol.penaltyA}/${sol.penaltyB}`);
      setText(metricMarginEl, `A +${sol.metrics.marginA} B / B +${sol.metrics.marginB} B`);

      const minW = sol.metrics.minTriggerWeight;
      const isLowWeight = minW <= 1;
      if (metricWeightCell) metricWeightCell.dataset.warn = isLowWeight ? 'true' : 'false';
      setText(metricWeightEl, `${minW} bit${isLowWeight ? '（偏低预警）' : '（优良）'}`);

      // Update final URLs
      setText(finalUrlAEl, sol.urlA);
      setText(finalUrlBEl, sol.urlB);

      // Validation banner status
      const lowWeightWarn = sol.warnings.find((w) => w.code === 'LOW_TRIGGER_WEIGHT');
      const diffLabel = DIFF_TYPE_LABELS[sol.diffInfo?.diffType] || '1 字节差分';

      if (lowWeightWarn) {
        setValidation(
          'warning',
          `${lowWeightWarn.message}（下方可一键换用更高权重配对）`,
          inspection.suggestions || [],
          null,
          profileId
        );
      } else {
        const densityNote =
          sol.profile.tier === 'advanced'
            ? ' · v5-L 高密度档建议放大或均匀亮光扫码'
            : '';
        setValidation(
          'valid',
          `校验通过并完成求解：${diffLabel} · 触发区最小汉明重 ${minW} bit · #${sol.anchor}${densityNote}`,
          [],
          null,
          profileId
        );
      }

      renderWorkshopCanvas();

      store.updateWorkshopSnapshot({
        valid: true,
        profileId: sol.profileId,
        rotation: sol.rotation,
        previewState,
        solveMs: sol.solveMs,
        urlA: sol.urlA,
        urlB: sol.urlB,
      });
    } catch (err) {
      currentSolution = null;
      setActionButtonsEnabled(false);
      clearMetricsAndUrls();
      setValidation(
        'error',
        err?.message || '求解失败，请调整前缀或将锚点长度 +1 重试。',
        err?.suggestions || [],
        err?.recommendedProfileId || null,
        profileId
      );
      store.updateWorkshopSnapshot({
        valid: false,
        profileId,
        rotation,
        previewState,
        solveMs: null,
        urlA: null,
        urlB: null,
      });
    }
  }

  /* ---- Event Bindings ---- */

  if (form) {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      recomputeWorkshop();
    });
  }

  if (prefixAInput) {
    prefixAInput.addEventListener('input', recomputeWorkshop);
  }
  if (prefixBInput) {
    prefixBInput.addEventListener('input', recomputeWorkshop);
  }

  for (const radio of profileRadios) {
    radio.addEventListener('change', () => {
      if (radio.checked) {
        setSelectedProfileId(radio.value);
        recomputeWorkshop();
      }
    });
  }

  for (const radio of rotationRadios) {
    radio.addEventListener('change', recomputeWorkshop);
  }

  if (forceCrossBorderCheckbox) {
    forceCrossBorderCheckbox.addEventListener('change', recomputeWorkshop);
  }

  if (anchorLenInput) {
    anchorLenInput.addEventListener('input', recomputeWorkshop);
  }

  // Auto-generate optimal 1-byte diff prefixB from prefixA
  if (btnAutoPair) {
    btnAutoPair.addEventListener('click', () => {
      if (!prefixAInput || !prefixBInput) return;
      if (!prefixAInput.value.trim()) {
        prefixAInput.value = 'https://example.com/a/#';
      }
      const prefixA = prefixAInput.value;
      const curB = prefixBInput.value;
      const profileId = getSelectedProfileId();

      let inspect = inspectUrlPairDiff(prefixA, curB, profileId);
      let list = inspect.suggestions || [];

      if (list.length === 0) {
        // Retry with auto profile if current profile was too small
        const autoInspect = inspectUrlPairDiff(prefixA, curB, 'auto');
        list = autoInspect.suggestions || [];
        if (autoInspect.recommendedProfileId && autoInspect.recommendedProfileId !== profileId) {
          setSelectedProfileId(autoInspect.recommendedProfileId);
        }
      }

      if (list.length === 0) {
        showToast(inspect.error || '无法基于当前输入 A 生成合法配对，请检查 ASCII 与长度限制。', 'warn', 3600);
        recomputeWorkshop();
        return;
      }

      const best = list[0];
      prefixBInput.value = best.prefixB;
      recomputeWorkshop();
      showToast(
        `已生成最优合法差分 B（${best.label}${best.minTriggerWeight != null ? `，最小权重 ${best.minTriggerWeight} bit` : ''}）`,
        'ok'
      );
    });
  }

  // Preview A / B toggle
  for (const btn of previewStateButtons) {
    btn.addEventListener('click', () => {
      if (!currentSolution) return;
      const next = btn.dataset.wsPreview === 'B' ? 'B' : 'A';
      if (next === previewState) return;
      previewState = next;
      syncPreviewToggleButtons();
      renderWorkshopCanvas();
      store.updateWorkshopSnapshot({ previewState });
    });
  }

  // Push solved custom QR to Hero Stage (and linked Hamming Viz + A4 Print Studio)
  if (btnSendToStage) {
    btnSendToStage.addEventListener('click', () => {
      if (!currentSolution) {
        showToast('请先输入合法的 1 字节差分对完成求解。', 'warn');
        return;
      }
      store.setStageSolution(currentSolution, {
        activePreset: 'custom',
        localhostFallback: false,
        coverCols: 0,
      });
      showToast('已送入首屏互动舞台与 A4 折耳卡，可直接扫码测试！', 'ok');
      const stageSection = document.getElementById('stage');
      if (stageSection) {
        stageSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  }

  // Export crisp high-res pure B&W PNG (quietZone = 6)
  if (btnDownloadPng) {
    btnDownloadPng.addEventListener('click', () => {
      if (!currentSolution) {
        showToast('暂无可导出的二维码求解结果。', 'warn');
        return;
      }
      const coverCols = previewState === 'B' ? 4 : 0;
      const offscreen = document.createElement('canvas');
      renderQrToCanvas(offscreen, currentSolution, {
        coverCols,
        quietZone: DEFAULT_QUIET_ZONE,
        modulePx: 20,
        showXray: false,
        showCoverGuide: false,
        showOverCoverZone: false,
      });

      const filename = `coverflip-${currentSolution.profileId}-mask${currentSolution.mask}-state${previewState}.png`;
      offscreen.toBlob((blob) => {
        if (!blob) {
          showToast('PNG 编码失败，请重试。', 'error');
          return;
        }
        triggerBlobDownload(blob, filename);
        showToast(`已导出高清纯黑白 PNG（状态 ${previewState}，静区 6 格）`, 'ok');
      }, 'image/png');
    });
  }

  // Export crisp vector SVG (quietZone = 6)
  if (btnDownloadSvg) {
    btnDownloadSvg.addEventListener('click', () => {
      if (!currentSolution) {
        showToast('暂无可导出的二维码求解结果。', 'warn');
        return;
      }
      const coverCols = previewState === 'B' ? 4 : 0;
      const svgStr = buildQrSvg(currentSolution, {
        coverCols,
        quietZone: DEFAULT_QUIET_ZONE,
        moduleSize: 10,
        showXray: false,
        showCoverGuide: false,
        showOverCoverZone: false,
        title: `CoverFlip-QR (${currentSolution.profile.shortLabel}, State ${previewState})`,
      });
      const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
      const filename = `coverflip-${currentSolution.profileId}-mask${currentSolution.mask}-state${previewState}.svg`;
      triggerBlobDownload(blob, filename);
      showToast(`已导出矢量 SVG（状态 ${previewState}，静区 6 格）`, 'ok');
    });
  }

  // Initial sync & solve on boot
  syncPreviewToggleButtons();
  recomputeWorkshop();

  return {
    recompute: recomputeWorkshop,
    getSolution: () => currentSolution,
  };
}
