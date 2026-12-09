/**
 * Section 1 · Hero Stage Interactive Workbench View
 *
 * Manages:
 * - Instant binary flip (0 <-> 4) button & conflict-free Space shortcut
 * - 0..7 cover depth slider, detent buttons, external paper-strip track sync
 * - X-Ray & Cover Guide toggles with strict #FFFFFF/#000000 optical purity enforcement (quietZone = 6)
 * - Live local Reed-Solomon hard-decision decode telemetry with safe DOM diff-char highlighting
 * - Smart 3-tier scenario presets (online + localhost fallback, LAN Wi-Fi, offline text) & custom jump
 * - Stage profile switching (v3-M / v4-L / advanced v5-L)
 */

import { renderQrToCanvas } from '../core/index.js';
import {
  DEFAULT_QUIET_ZONE,
  ROTATION_LABELS,
  buildLanPresetConfig,
  buildOnlinePresetConfig,
  buildTextPresetConfig,
  copyTextToClipboard,
  formatHostForUrl,
  renderDiffText,
  setText,
  showToast,
  store,
} from './state.js';

function formatCoverReadout(cols, evalState) {
  if (cols === 0) return '0 列（未遮挡 · 原态 A）';
  if (cols >= 1 && cols <= 3) {
    if (evalState?.state === 'A') {
      return `${cols} 列（过渡区 · 仍在 A 球边缘，余量 ${evalState.marginRemaining} B）`;
    }
    if (evalState?.state === 'B') {
      return `${cols} 列（过渡区 · 提前落入 B 球，余量 ${evalState.marginRemaining} B）`;
    }
    return `${cols} 列（过渡死区 · 双球之外不可译）`;
  }
  if (cols === 4) return '4 列（标准 B 态 · 触发组全中）';
  if (cols === 5) return '5 列（+1 列过遮免疫 · B 态无损）';
  if (cols === 6) return '6 列（+2 列过遮免疫 · B 态无损）';
  return '7 列（撞击 c=6 定时线 · 网格失锁）';
}

function formatHeaderStateLabel(evalState) {
  const { state, coverCols } = evalState;
  if (state === 'A') return coverCols === 0 ? '通道 A · 原态' : '通道 A · 球缘';
  if (state === 'B') {
    return coverCols >= 5 ? `通道 B · +${coverCols - 4} 免疫` : '通道 B · 翻面';
  }
  if (state === 'TIMING_COLLISION') return '定时线冲突';
  return '过渡死区 · 拒译';
}

function formatDecodeTitle(evalState) {
  const { state, coverCols } = evalState;
  if (state === 'A') {
    return coverCols === 0 ? '通道 A · 未遮挡原态' : '通道 A · 过渡区球缘（尚未翻面）';
  }
  if (state === 'B') {
    if (coverCols >= 5) return `通道 B · +${coverCols - 4} 列过遮免疫`;
    if (coverCols === 4) return '通道 B · 盖白翻面成功';
    return '通道 B · 过渡区提前翻面';
  }
  if (state === 'TIMING_COLLISION') return '定时线冲突 · 同步网格失锁';
  return '过渡死区 · 两球之外不可译';
}

function formatFlipButtonText(coverCols) {
  if (coverCols === 0) return '一键盖白翻面（A ⇄ B）';
  if (coverCols >= 1 && coverCols <= 3) return '一键推满 4 列（进入通道 B）';
  if (coverCols >= 4 && coverCols <= 6) return '一键撤回纯白条（恢复通道 A）';
  return '一键撤回白条（复位至通道 A）';
}

/**
 * Determine whether keyboard event target should receive Space natively instead of triggering flip.
 */
function isInteractiveSpaceTarget(target) {
  if (!target || !(target instanceof Element)) return false;
  const tag = target.tagName;
  if (
    tag === 'INPUT' ||
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    tag === 'BUTTON' ||
    tag === 'A' ||
    tag === 'SUMMARY'
  ) {
    return true;
  }
  if (target.isContentEditable) return true;
  if (target.closest('[contenteditable="true"], [contenteditable=""]')) return true;
  return false;
}

/**
 * Initialize Section 1 Stage workbench and header live status pill.
 */
export function initStageView() {
  // Header status capsule
  const stageSection = document.getElementById('stage');
  const headerPill = document.getElementById('header-status-pill');
  const headerStateLabel = document.getElementById('header-state-label');
  const headerSolveMs = document.getElementById('header-solve-ms');

  // Platen & QR optical stage
  const platen = document.getElementById('stage-optical-platen');
  const rotationBadge = document.getElementById('stage-rotation-badge');
  const toggleXray = document.getElementById('toggle-xray');
  const toggleCoverGuide = document.getElementById('toggle-cover-guide');
  const xrayWarningBar = document.getElementById('xray-warning-bar');
  const stageCanvas = document.getElementById('stage-qr-canvas');

  // Flip button, slider & detents
  const btnFlipToggle = document.getElementById('btn-flip-toggle');
  const flipBtnText = document.getElementById('flip-btn-text');
  const coverSlider = document.getElementById('cover-slider');
  const coverColsReadout = document.getElementById('cover-cols-readout');
  const detentButtons = Array.from(
    document.querySelectorAll('#cover-detents [data-cover-detent]')
  );

  // Live RS Decode telemetry card
  const decodeCard = document.getElementById('stage-decode-card');
  const decodeStateTitle = document.getElementById('decode-state-title');
  const decodeMarginPill = document.getElementById('decode-margin-pill');
  const decodeOutputText = document.getElementById('decode-output-text');
  const decodeAnchorValue = document.getElementById('decode-anchor-value');
  const decodeDistA = document.getElementById('decode-dist-a');
  const decodeDistB = document.getElementById('decode-dist-b');
  const decodeRsStatus = document.getElementById('decode-rs-status');

  // Presets & LAN drawer
  const presetButtons = Array.from(
    document.querySelectorAll('#preset-selector [data-preset]')
  );
  const localhostNotice = document.getElementById('localhost-fallback-notice');
  const lanPanel = document.getElementById('preset-lan-panel');
  const lanIpInput = document.getElementById('lan-ip-input');
  const lanPortInput = document.getElementById('lan-port-input');
  const btnApplyLan = document.getElementById('btn-apply-lan');
  const lanServerCmd = document.getElementById('lan-server-cmd');
  const btnCopyLanCmd = document.getElementById('btn-copy-lan-cmd');
  const textNotice = document.getElementById('preset-text-notice');

  // Stage profile selectors (primary + advanced disclosure)
  const profileButtons = Array.from(
    document.querySelectorAll('[data-stage-profile]')
  );
  const advancedProfileDetails = document.getElementById('stage-advanced-profile');

  function syncLanServerCommand() {
    if (!lanServerCmd || !lanPortInput) return;
    const portNum = Number(String(lanPortInput.value || '').trim());
    const safePort = Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 ? portNum : 8080;
    setText(lanServerCmd, `python -m http.server ${safePort} --bind 0.0.0.0`);
  }

  function renderStageCanvas() {
    const { solution, coverCols, showXray, showCoverGuide, highlightRole } = store.getState();
    if (!stageCanvas || !solution) return;

    renderQrToCanvas(stageCanvas, solution, {
      coverCols,
      quietZone: DEFAULT_QUIET_ZONE,
      showXray,
      highlightRole: showXray ? highlightRole : null,
      showCoverGuide,
      showOverCoverZone: showCoverGuide,
      targetPx: 540,
    });
  }

  function resolveDeadZoneCol() {
    const trajectory = store.getTrajectoryStates();
    const deadCols = trajectory
      .filter((ev) => ev && ev.coverCols >= 1 && ev.coverCols <= 3 && ev.state === 'DEAD_ZONE')
      .map((ev) => ev.coverCols);
    if (deadCols.length === 0) return 2;
    deadCols.sort((a, b) => {
      const diff = Math.abs(a - 2) - Math.abs(b - 2);
      return diff !== 0 ? diff : b - a;
    });
    return deadCols[0];
  }

  function isStageProminentlyVisible() {
    if (!stageSection) return false;
    const rect = stageSection.getBoundingClientRect();
    const vh = window.innerHeight || document.documentElement.clientHeight || 0;
    if (vh <= 0) return false;
    const visibleTop = Math.max(0, rect.top);
    const visibleBottom = Math.min(vh, rect.bottom);
    return visibleBottom - visibleTop >= 120;
  }

  function renderStageUI() {
    const state = store.getState();
    const {
      solution,
      evalState,
      coverCols,
      showXray,
      showCoverGuide,
      activePreset,
      localhostFallback,
      lanPanelOpen,
    } = state;
    if (!solution || !evalState) return;

    const evalCode = evalState.state;
    const t = solution.profile.t;

    // 1. Header live capsule
    if (headerPill) headerPill.dataset.state = evalCode;
    setText(headerStateLabel, formatHeaderStateLabel(evalState));
    setText(headerSolveMs, `${solution.solveMs.toFixed(2)} ms`);

    // 2. Platen attributes, toolbar & optical purity warning
    if (platen) {
      platen.dataset.state = evalCode;
      platen.dataset.coverCols = String(coverCols);
      platen.dataset.xray = showXray ? 'true' : 'false';
    }
    const rotLabel = ROTATION_LABELS[solution.rotation] || '左侧遮挡';
    setText(rotationBadge, `${rotLabel} · ${solution.profile.shortLabel}`);

    if (toggleXray && toggleXray.checked !== showXray) {
      toggleXray.checked = showXray;
    }
    if (toggleCoverGuide && toggleCoverGuide.checked !== showCoverGuide) {
      toggleCoverGuide.checked = showCoverGuide;
    }
    if (xrayWarningBar) {
      const hasOpticalOverlay = showXray || showCoverGuide;
      xrayWarningBar.hidden = !hasOpticalOverlay;
      if (showXray && showCoverGuide) {
        setText(
          xrayWarningBar,
          '透视着色与遮挡导引线仅供观察辅助，手机真机扫码前请先关闭 X-Ray 与导引线以恢复纯黑白对比度。'
        );
      } else if (showXray) {
        setText(
          xrayWarningBar,
          '透视着色仅供观察码字归属，手机真机扫码前请先关闭 X-Ray 以恢复纯黑白对比度。'
        );
      } else if (showCoverGuide) {
        setText(
          xrayWarningBar,
          '遮挡导引线与过遮区彩带仅供演示对齐参考，手机真机扫码前请先关闭导引线以恢复纯黑白对比度。'
        );
      }
    }

    // 3. Flip button, range slider & detent buttons
    if (btnFlipToggle) {
      btnFlipToggle.dataset.flipped = coverCols >= 4 ? 'true' : 'false';
    }
    setText(flipBtnText, formatFlipButtonText(coverCols));

    if (coverSlider && Number(coverSlider.value) !== coverCols) {
      coverSlider.value = String(coverCols);
    }
    setText(coverColsReadout, formatCoverReadout(coverCols, evalState));

    for (const btn of detentButtons) {
      const detentVal = Number(btn.dataset.coverDetent);
      const pressed =
        detentVal === 2
          ? coverCols >= 1 && coverCols <= 3 && evalCode === 'DEAD_ZONE'
          : coverCols === detentVal;
      btn.setAttribute('aria-pressed', pressed ? 'true' : 'false');
    }

    // 4. Real-time RS hard-decision telemetry card
    if (decodeCard) decodeCard.dataset.state = evalCode;
    setText(decodeStateTitle, formatDecodeTitle(evalState));

    if (evalCode === 'A' || evalCode === 'B') {
      setText(decodeMarginPill, `余量 +${evalState.marginRemaining} B（t=${t}）`);
      renderDiffText(
        decodeOutputText,
        evalState.decodedText,
        solution.diffInfo?.diffCharIndices || []
      );
      setText(
        decodeRsStatus,
        `RS 硬判决纠回 ${evalState.rsCorrectedBytes} B · 伴随式归零通过（Mask ${solution.mask}）`
      );
    } else if (evalCode === 'TIMING_COLLISION') {
      setText(decodeMarginPill, 'c=6 垂直定时线被覆盖');
      setText(
        decodeOutputText,
        '网格采样失锁：遮白深入第 7 列已抹除 ISO 18004 垂直定时线（c=6），标准扫码器无法对齐模块网格。'
      );
      setText(
        decodeRsStatus,
        `同步定时线损毁，跳过 RS 译码（理论码字距 C₁=${evalState.dA} B / C₂=${evalState.dB} B）`
      );
    } else {
      setText(decodeMarginPill, `超纠错半径 t=${t}`);
      setText(
        decodeOutputText,
        `RS 硬判决安全拒译：当前向量 W 落在两纠错球之外（dA=${evalState.dA} B、dB=${evalState.dB} B 均大于 t=${t} B），不会误跳链接。`
      );
      setText(
        decodeRsStatus,
        `伴随式非零且超出纠错半径 t=${t} B · Berlekamp-Massey 拒译`
      );
    }

    setText(decodeAnchorValue, solution.anchor);
    setText(decodeDistA, String(evalState.dA));
    setText(decodeDistB, String(evalState.dB));

    // 5. Scenario preset toggles & contextual drawers/notices
    for (const btn of presetButtons) {
      const preset = btn.dataset.preset;
      btn.setAttribute('aria-pressed', preset === activePreset ? 'true' : 'false');
    }
    if (localhostNotice) {
      localhostNotice.hidden = !(activePreset === 'online' && localhostFallback && !lanPanelOpen);
    }
    if (lanPanel) {
      lanPanel.hidden = !lanPanelOpen;
    }
    if (textNotice) {
      textNotice.hidden = !(activePreset === 'text' && !lanPanelOpen);
    }

    // 6. Profile toggle buttons (including advanced disclosure v5-L)
    for (const btn of profileButtons) {
      const pid = btn.dataset.stageProfile;
      btn.setAttribute('aria-pressed', pid === solution.profileId ? 'true' : 'false');
    }
    if (advancedProfileDetails && solution.profileId === 'v5-l-4col') {
      advancedProfileDetails.open = true;
    }

    // 7. Render optical QR canvas
    renderStageCanvas();
  }

  /* ---- Event Bindings ---- */

  // Instant binary flip (0 <-> 4, zero transition frames)
  if (btnFlipToggle) {
    btnFlipToggle.addEventListener('click', () => {
      store.toggleFlip();
    });
  }

  // Global Space shortcut (guarded against interactive controls & off-screen stage)
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'Space' && e.key !== ' ') return;
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    if (isInteractiveSpaceTarget(e.target)) return;
    if (!isStageProminentlyVisible()) return;
    e.preventDefault();
    store.toggleFlip();
  });

  // Slider 0..7
  if (coverSlider) {
    coverSlider.addEventListener('input', () => {
      store.setCoverCols(Number(coverSlider.value));
    });
  }

  // Detent snap buttons (dynamically resolves true DEAD_ZONE column for detent 2)
  for (const btn of detentButtons) {
    btn.addEventListener('click', () => {
      const val = Number(btn.dataset.coverDetent);
      if (val === 2) {
        store.setCoverCols(resolveDeadZoneCol());
      } else if (Number.isInteger(val)) {
        store.setCoverCols(val);
      }
    });
  }

  // X-Ray & Cover guide checkboxes
  if (toggleXray) {
    toggleXray.addEventListener('change', () => {
      store.setShowXray(toggleXray.checked);
    });
  }

  if (toggleCoverGuide) {
    toggleCoverGuide.addEventListener('change', () => {
      store.setShowCoverGuide(toggleCoverGuide.checked);
    });
  }

  // Apply LAN preset from input fields
  function applyLanFromInputs(notify = true) {
    const rawIp = lanIpInput ? lanIpInput.value : '192.168.1.100';
    const rawPort = lanPortInput ? lanPortInput.value : '8080';
    syncLanServerCommand();

    const res = buildLanPresetConfig(rawIp, rawPort);
    if (!res.ok) {
      showToast(res.error, 'warn', 3800);
      return false;
    }
    const cfg = res.config;
    try {
      store.solveAndLoadStage({
        prefixA: cfg.prefixA,
        prefixB: cfg.prefixB,
        profileId: cfg.profileId,
        rotation: 0,
        activePreset: 'lan',
        localhostFallback: false,
        lanPanelOpen: true,
        coverCols: 0,
        lanIp: cfg.lanIp,
        lanPort: cfg.lanPort,
      });
      if (notify) {
        const displayHost = cfg.lanHostPart || formatHostForUrl(cfg.lanIp);
        showToast(`已生成局域网双态码：http://${displayHost}:${cfg.lanPort}/a/#`, 'ok');
      }
      return true;
    } catch (err) {
      showToast(err?.message || '局域网双态码求解失败。', 'error', 3800);
      return false;
    }
  }

  // Scenario preset switcher
  for (const btn of presetButtons) {
    btn.addEventListener('click', () => {
      const preset = btn.dataset.preset;
      if (preset === 'online') {
        const cfg = buildOnlinePresetConfig();
        store.solveAndLoadStage({
          prefixA: cfg.prefixA,
          prefixB: cfg.prefixB,
          profileId: cfg.profileId,
          rotation: 0,
          activePreset: 'online',
          localhostFallback: cfg.localhostFallback,
          coverCols: 0,
        });
        return;
      }

      if (preset === 'lan') {
        syncLanServerCommand();
        store.setLanPanelOpen(true);
        applyLanFromInputs(false);
        return;
      }

      if (preset === 'text') {
        const cfg = buildTextPresetConfig();
        store.solveAndLoadStage({
          prefixA: cfg.prefixA,
          prefixB: cfg.prefixB,
          profileId: cfg.profileId,
          rotation: 0,
          activePreset: 'text',
          localhostFallback: false,
          coverCols: 0,
        });
        return;
      }

      if (preset === 'custom') {
        const workshopSection = document.getElementById('workshop');
        const prefixAInput = document.getElementById('workshop-prefix-a');
        if (workshopSection) {
          workshopSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
        if (prefixAInput) {
          window.setTimeout(() => {
            try {
              prefixAInput.focus({ preventScroll: true });
            } catch {
              prefixAInput.focus();
            }
          }, 260);
        }
      }
    });
  }

  // LAN panel controls
  if (lanPortInput) {
    lanPortInput.addEventListener('input', syncLanServerCommand);
    lanPortInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        applyLanFromInputs(true);
      }
    });
  }

  if (lanIpInput) {
    lanIpInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        applyLanFromInputs(true);
      }
    });
  }

  if (btnApplyLan) {
    btnApplyLan.addEventListener('click', () => {
      applyLanFromInputs(true);
    });
  }

  if (btnCopyLanCmd) {
    btnCopyLanCmd.addEventListener('click', () => {
      syncLanServerCommand();
      copyTextToClipboard(
        lanServerCmd?.textContent || 'python -m http.server 8080 --bind 0.0.0.0',
        '已复制局域网起服命令'
      );
    });
  }

  // Stage profile switcher
  for (const btn of profileButtons) {
    btn.addEventListener('click', () => {
      const targetProfile = btn.dataset.stageProfile;
      const result = store.switchStageProfile(targetProfile);
      if (!result.ok) {
        showToast(result.error, 'warn', 4000);
        renderStageUI();
      } else if (!result.unchanged) {
        showToast(`已切换规格档至 ${result.solution.profile.shortLabel}`, 'ok', 2200);
      }
    });
  }

  // Subscribe to store updates
  store.subscribe(({ reason }) => {
    if (
      reason === 'solution' ||
      reason === 'coverCols' ||
      reason === 'xray' ||
      reason === 'guide' ||
      reason === 'highlight' ||
      reason === 'lanPanel'
    ) {
      renderStageUI();
    }
  });

  syncLanServerCommand();
  renderStageUI();

  return {
    render: renderStageUI,
  };
}
