/**
 * CoverFlip-QR Global UI State Store, Scenario Presets & Safe DOM/SVG Utilities
 *
 * Security & Optical invariants:
 * - Strict safe DOM construction (no raw HTML injection APIs) across all UI modules.
 * - SVG mounting strictly uses DOMParser('image/svg+xml') + importNode + replaceChildren.
 * - Default QR quietZone is locked to 6 modules for reliable camera & dual-decoder scanning.
 */

import {
  PROFILES,
  evaluateCoveredState,
  inspectUrlPairDiff,
  recommendProfile,
  solveCoverFlip,
} from '../core/index.js';

export const DEFAULT_QUIET_ZONE = 6;

export const FALLBACK_ONLINE_PREFIX_A = 'https://azwosile.github.io/coverflip-qr/a/#';
export const FALLBACK_ONLINE_PREFIX_B = 'https://azwosile.github.io/coverflip-qr/b/#';

export const TEXT_PRESET_PREFIX_A = 'COVERFLIP-QR | STATE: A | #';
export const TEXT_PRESET_PREFIX_B = 'COVERFLIP-QR | STATE: B | #';

export const ROTATION_LABELS = Object.freeze({
  0: '左侧遮挡',
  90: '顶部遮挡',
  180: '右侧遮挡',
  270: '底部遮挡',
});

export const ROTATION_EDGE_LABELS = Object.freeze({
  0: '左缘',
  90: '上缘',
  180: '右缘',
  270: '下缘',
});

/**
 * Parse a strict dotted-quad IPv4 string (each octet 0..255, no leading zeros except "0").
 * Returns a 4-element integer array or null if invalid.
 */
function parseStrictIPv4(str) {
  const parts = String(str).split('.');
  if (parts.length !== 4) return null;
  const octets = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    octets.push(n);
  }
  return octets;
}

/**
 * Parse a strict RFC 4291 / RFC 5952 IPv6 address (without outer brackets) into 8 16-bit integers.
 * Returns an 8-element integer array or null if invalid.
 */
function parseStrictIPv6(str) {
  const s = String(str);
  if (!s || !/^[0-9a-fA-F:.]+$/.test(s)) return null;
  if ((s.match(/:/g) || []).length < 2) return null;
  if (s.includes(':::')) return null;
  if ((s.startsWith(':') && !s.startsWith('::')) || (s.endsWith(':') && !s.endsWith('::'))) {
    return null;
  }

  const halves = s.split('::');
  if (halves.length > 2) return null;

  const parseSegmentList = (segment, allowIpv4Tail) => {
    if (!segment) return [];
    const tokens = segment.split(':');
    const out = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (!tok) return null;
      if (tok.includes('.')) {
        if (!allowIpv4Tail || i !== tokens.length - 1) return null;
        const v4 = parseStrictIPv4(tok);
        if (!v4) return null;
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/.test(tok)) return null;
        out.push(parseInt(tok, 16));
      }
    }
    return out;
  };

  if (halves.length === 1) {
    const full = parseSegmentList(halves[0], true);
    if (!full || full.length !== 8) return null;
    return full;
  }

  const left = parseSegmentList(halves[0], false);
  const right = parseSegmentList(halves[1], true);
  if (!left || !right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array(missing).fill(0), ...right];
}

/**
 * Validate a strict RFC 1123 ASCII hostname (rejects numeric-only TLD/single label, underscores, etc.).
 */
function isValidRfcHostname(str) {
  if (!str || str.length > 253) return false;
  if (str.startsWith('.') || str.endsWith('.')) return false;
  const labels = str.split('.');
  for (const label of labels) {
    if (!label || label.length > 63) return false;
    if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(label)) return false;
  }
  const lastLabel = labels[labels.length - 1];
  if (/^\d+$/.test(lastLabel)) return false;
  return true;
}

/**
 * Format an IP or hostname safely for URL authority display (wrapping IPv6 in `[...]`).
 */
export function formatHostForUrl(host) {
  const s = String(host || '').trim();
  if (!s) return '';
  const bare = s.startsWith('[') && s.endsWith(']') ? s.slice(1, -1) : s;
  return bare.includes(':') ? `[${bare}]` : bare;
}

/**
 * Determine whether the current location is a non-phone-scannable local/loopback/file origin.
 */
export function isLocalOrFileOrigin(loc = typeof window !== 'undefined' ? window.location : null) {
  if (!loc) return true;
  const proto = String(loc.protocol || '').toLowerCase();
  if (proto !== 'http:' && proto !== 'https:') return true;

  const host = String(loc.hostname || '').toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    /^127\./.test(host) ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '[::1]' ||
    host === '::' ||
    host === '[::]' ||
    host.endsWith('.localhost')
  ) {
    return true;
  }
  return false;
}

/**
 * Compute base directory URL ending with `/` from window.location.
 */
function resolveOriginBaseDir(loc = window.location) {
  let pathname = String(loc.pathname || '/');
  if (pathname.endsWith('/index.html')) {
    pathname = pathname.slice(0, -'index.html'.length);
  } else if (!pathname.endsWith('/')) {
    const lastSlash = pathname.lastIndexOf('/');
    const tail = pathname.slice(lastSlash + 1);
    if (tail.includes('.')) {
      pathname = pathname.slice(0, lastSlash + 1);
    } else {
      pathname = `${pathname}/`;
    }
  }
  return `${loc.origin}${pathname}`;
}

/**
 * Construct the `online` preset configuration, avoiding un-scannable localhost/file QR codes.
 */
export function buildOnlinePresetConfig(loc = typeof window !== 'undefined' ? window.location : null) {
  const isLocal = isLocalOrFileOrigin(loc);
  if (isLocal) {
    return {
      preset: 'online',
      prefixA: FALLBACK_ONLINE_PREFIX_A,
      prefixB: FALLBACK_ONLINE_PREFIX_B,
      profileId: 'v4-l-4col',
      rotation: 0,
      localhostFallback: true,
    };
  }

  const baseDir = resolveOriginBaseDir(loc);
  const candidateA = `${baseDir}a/#`;
  const candidateB = `${baseDir}b/#`;
  const check = inspectUrlPairDiff(candidateA, candidateB, 'auto');

  if (check.ok && check.profileId) {
    return {
      preset: 'online',
      prefixA: candidateA,
      prefixB: candidateB,
      profileId: check.profileId,
      rotation: 0,
      localhostFallback: false,
    };
  }

  return {
    preset: 'online',
    prefixA: FALLBACK_ONLINE_PREFIX_A,
    prefixB: FALLBACK_ONLINE_PREFIX_B,
    profileId: 'v4-l-4col',
    rotation: 0,
    localhostFallback: true,
  };
}

/**
 * Strictly validate and construct the `lan` preset configuration from user IP/hostname & port.
 * Accepts valid IPv4 (rejects 127.0.0.0/8, 0.0.0.0), valid IPv6 (rejects ::1, ::, IPv4-mapped loopback),
 * or RFC 1123 hostnames (rejects localhost, *.localhost, @, whitespace/slashes, trailing :port).
 */
export function buildLanPresetConfig(rawIp, rawPort) {
  const ip = String(rawIp || '').trim();
  const portNum = Number(String(rawPort || '').trim());

  if (!ip) {
    return { ok: false, error: '请输入本机局域网 IP 地址（例如 192.168.1.100）。' };
  }
  if (/[\s/\\?#@]/.test(ip) || !/^[\x21-\x7e]+$/.test(ip)) {
    return {
      ok: false,
      error: '局域网地址仅支持合法 IPv4、IPv6 或规范主机名（禁止空格、@、斜杠及路径字符）。',
    };
  }

  let normalizedIp = '';
  let hostPart = '';

  const hasBrackets = ip.includes('[') || ip.includes(']');
  if (hasBrackets || ip.includes(':')) {
    let candidateV6 = ip;
    if (hasBrackets) {
      if (!ip.startsWith('[') || !ip.endsWith(']')) {
        return {
          ok: false,
          error: 'IPv6 方括号格式不合法；请勿在地址栏附带端口号，端口请填写在右侧「端口」栏。',
        };
      }
      candidateV6 = ip.slice(1, -1);
    }

    const hextets = parseStrictIPv6(candidateV6);
    if (!hextets) {
      if (!hasBrackets && /^[^:]+:\d+$/.test(ip)) {
        return {
          ok: false,
          error: '请勿在 IP 地址中附带端口号（例如 :8080），请在右侧「端口」栏填写端口。',
        };
      }
      return {
        ok: false,
        error: 'IPv6 地址格式不合法，或包含多余的冒号/端口。',
      };
    }

    const isAllZero = hextets.every((v) => v === 0);
    const isLoopbackV6 =
      hextets[0] === 0 &&
      hextets[1] === 0 &&
      hextets[2] === 0 &&
      hextets[3] === 0 &&
      hextets[4] === 0 &&
      hextets[5] === 0 &&
      hextets[6] === 0 &&
      hextets[7] === 1;
    const isMappedV4 =
      hextets[0] === 0 &&
      hextets[1] === 0 &&
      hextets[2] === 0 &&
      hextets[3] === 0 &&
      hextets[4] === 0 &&
      hextets[5] === 0xffff;
    const isMappedForbidden =
      isMappedV4 && (((hextets[6] >> 8) & 0xff) === 127 || (hextets[6] === 0 && hextets[7] === 0));

    if (isAllZero || isLoopbackV6 || isMappedForbidden) {
      return {
        ok: false,
        error: '请勿填入 ::1 或 :: 等回环/未指定 IPv6 地址（手机无法访问电脑回环地址），请填写路由器分配的局域网地址。',
      };
    }

    normalizedIp = candidateV6;
    hostPart = `[${candidateV6}]`;
  } else if (/^\d+(\.\d+)*$/.test(ip)) {
    const octets = parseStrictIPv4(ip);
    if (!octets) {
      return {
        ok: false,
        error: 'IPv4 地址格式不合法：需为 4 段 0–255 的十进制数字（例如 192.168.1.100）。',
      };
    }
    const isLoopbackV4 = octets[0] === 127;
    const isUnspecifiedV4 = octets[0] === 0 && octets[1] === 0 && octets[2] === 0 && octets[3] === 0;
    if (isLoopbackV4 || isUnspecifiedV4) {
      return {
        ok: false,
        error: '请勿填入 127.0.0.0/8 回环网段或 0.0.0.0（手机无法访问电脑回环地址），请填写路由器分配的局域网 IP。',
      };
    }
    normalizedIp = ip;
    hostPart = ip;
  } else {
    if (!isValidRfcHostname(ip)) {
      return {
        ok: false,
        error: '主机名不符合 RFC 规范：仅允许 ASCII 字母、数字、连字符与点号，且不可越界或以连字符开头/结尾。',
      };
    }
    const lowerHost = ip.toLowerCase();
    if (lowerHost === 'localhost' || lowerHost.endsWith('.localhost')) {
      return {
        ok: false,
        error: '请勿填入 localhost 或 *.localhost（手机无法访问电脑回环地址），请填写路由器分配的局域网 IP 或主机名。',
      };
    }
    normalizedIp = ip;
    hostPart = ip;
  }

  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    return { ok: false, error: '端口号必须为 1 到 65535 之间的整数。' };
  }

  const prefixA = `http://${hostPart}:${portNum}/a/#`;
  const prefixB = `http://${hostPart}:${portNum}/b/#`;

  // Defense-in-depth: ensure WHATWG URL parser accepts the authority and never normalizes to loopback
  try {
    const parsed = new URL(prefixA);
    const parsedHost = parsed.hostname.toLowerCase();
    if (
      parsedHost === 'localhost' ||
      parsedHost.endsWith('.localhost') ||
      /^127\./.test(parsedHost) ||
      parsedHost === '0.0.0.0' ||
      parsedHost === '::1' ||
      parsedHost === '[::1]' ||
      parsedHost === '::' ||
      parsedHost === '[::]'
    ) {
      return {
        ok: false,
        error: '请勿填入本机回环或未指定地址（手机无法访问电脑回环地址），请填写路由器分配的局域网 IP。',
      };
    }
  } catch {
    return { ok: false, error: '局域网地址无法构成合法 HTTP URL，请检查输入格式。' };
  }

  const check = inspectUrlPairDiff(prefixA, prefixB, 'auto');

  if (!check.ok) {
    return { ok: false, error: check.error || '局域网地址无法构成合法 1 字节差分对。' };
  }

  const profileId = recommendProfile(prefixA.length) || 'v4-l-4col';
  return {
    ok: true,
    config: {
      preset: 'lan',
      prefixA,
      prefixB,
      profileId,
      rotation: 0,
      localhostFallback: false,
      lanIp: normalizedIp,
      lanHostPart: hostPart,
      lanPort: portNum,
    },
  };
}

/**
 * Construct the offline plain-text preset (`v3-m-4col`).
 */
export function buildTextPresetConfig() {
  return {
    preset: 'text',
    prefixA: TEXT_PRESET_PREFIX_A,
    prefixB: TEXT_PRESET_PREFIX_B,
    profileId: 'v3-m-4col',
    rotation: 0,
    localhostFallback: false,
  };
}

/* ==========================================================================
   Safe DOM, SVG, Toast, Clipboard & Download Utilities (Safe Node APIs Only)
   ========================================================================== */

export function setText(el, value) {
  if (!el) return;
  el.textContent = value == null ? '' : String(value);
}

/**
 * Render decoded string safely with diff characters wrapped in `<span class="diff-char">`.
 * Strictly safe DOM node construction.
 */
export function renderDiffText(container, text, diffCharIndices = []) {
  if (!container) return;
  const str = String(text ?? '');
  const diffSet = new Set(Array.isArray(diffCharIndices) ? diffCharIndices : []);
  const frag = document.createDocumentFragment();

  let run = '';
  for (let i = 0; i < str.length; i++) {
    if (diffSet.has(i)) {
      if (run) {
        frag.appendChild(document.createTextNode(run));
        run = '';
      }
      const span = document.createElement('span');
      span.className = 'diff-char';
      span.textContent = str[i];
      frag.appendChild(span);
    } else {
      run += str[i];
    }
  }
  if (run) {
    frag.appendChild(document.createTextNode(run));
  }
  container.replaceChildren(frag);
}

/**
 * Safely parse an SVG string via DOMParser and mount it via importNode + replaceChildren.
 * Strictly safe DOM node construction.
 */
export function mountSvgSafely(container, svgString) {
  if (!container) return null;
  const parser = new DOMParser();
  const doc = parser.parseFromString(String(svgString), 'image/svg+xml');
  const parserError = doc.querySelector('parsererror');
  const root = doc.documentElement;
  if (parserError || !root || root.tagName.toLowerCase() !== 'svg') {
    throw new Error('SVG 解析失败：返回内容不是合法的 SVG 根节点。');
  }
  const imported = document.importNode(root, true);
  container.replaceChildren(imported);
  return imported;
}

/**
 * Display a non-intrusive accessible toast notification in `#toast-region`.
 */
export function showToast(message, tone = 'info', durationMs = 3000) {
  const region = document.getElementById('toast-region');
  if (!region) return;

  while (region.children.length >= 4) {
    region.removeChild(region.firstElementChild);
  }

  const item = document.createElement('div');
  item.className = 'toast-item';
  item.dataset.tone = tone;
  item.textContent = String(message);
  region.appendChild(item);

  const timer = window.setTimeout(() => {
    if (item.parentNode === region) {
      region.removeChild(item);
    }
  }, Math.max(1200, Number(durationMs) || 3000));

  item.addEventListener('click', () => {
    window.clearTimeout(timer);
    if (item.parentNode === region) {
      region.removeChild(item);
    }
  });
}

/**
 * Copy text to clipboard with graceful fallback on non-HTTPS LAN origins.
 */
export async function copyTextToClipboard(text, successMessage = '已复制到剪贴板') {
  const str = String(text ?? '');
  if (!str) return false;

  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(str);
      showToast(successMessage, 'ok');
      return true;
    }
  } catch {
    // Fall through to legacy selection copy
  }

  try {
    const ta = document.createElement('textarea');
    ta.value = str;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (ok) {
      showToast(successMessage, 'ok');
      return true;
    }
  } catch {
    // Ignore and surface manual copy hint
  }

  showToast('自动复制受限，请手动选中命令文本复制。', 'warn');
  return false;
}

/**
 * Trigger a browser file download from a Blob without leaving DOM clutter.
 */
export function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/* ==========================================================================
   Central Reactive Store (Pub/Sub)
   ========================================================================== */

class AppStore {
  constructor() {
    this._listeners = new Set();
    this._evalCache = new Map();
    this._state = {
      theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
      activePreset: 'online',
      localhostFallback: false,
      lanPanelOpen: false,
      lanIp: '192.168.1.100',
      lanPort: 8080,
      coverCols: 0,
      showXray: false,
      showCoverGuide: false,
      highlightRole: null,
      solution: null,
      evalState: null,
      workshopSnapshot: {
        valid: false,
        profileId: 'v4-l-4col',
        rotation: 0,
        previewState: 'A',
        solveMs: null,
        urlA: null,
        urlB: null,
      },
      printSnapshot: {
        qrSizeMm: 90,
        moduleMm: 2.73,
        marginMm: 2.73,
        hasPreviewSvg: false,
        hasPrintSheetSvg: false,
      },
    };
  }

  getState() {
    return this._state;
  }

  subscribe(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  _emit(reason, changedKeys = []) {
    const payload = {
      reason,
      changedKeys,
      state: this._state,
    };
    for (const fn of this._listeners) {
      try {
        fn(payload);
      } catch (err) {
        console.error('[CoverFlip-QR] Store listener error:', err);
      }
    }
  }

  /**
   * Evaluate and cache `evaluateCoveredState(solution, cols)` for the current solution.
   */
  getEvaluatedState(cols = this._state.coverCols) {
    const sol = this._state.solution;
    if (!sol) return null;
    const clamped = Math.max(0, Math.min(7, Math.round(Number(cols) || 0)));
    if (!this._evalCache.has(clamped)) {
      this._evalCache.set(clamped, evaluateCoveredState(sol, clamped));
    }
    return this._evalCache.get(clamped);
  }

  /**
   * Evaluate trajectory states coverCols = 0..6 for Hamming sphere path rendering.
   */
  getTrajectoryStates() {
    const sol = this._state.solution;
    if (!sol) return [];
    const list = [];
    for (let c = 0; c <= 6; c++) {
      list.push(this.getEvaluatedState(c));
    }
    return list;
  }

  /**
   * Commit a newly solved stage solution.
   */
  setStageSolution(solution, meta = {}) {
    this._evalCache.clear();
    const nextCoverCols =
      meta.coverCols !== undefined
        ? Math.max(0, Math.min(7, Math.round(Number(meta.coverCols) || 0)))
        : this._state.coverCols;

    const nextLanPanelOpen =
      meta.lanPanelOpen !== undefined
        ? Boolean(meta.lanPanelOpen)
        : meta.activePreset !== undefined
        ? meta.activePreset === 'lan'
        : this._state.lanPanelOpen;

    this._state = {
      ...this._state,
      solution,
      coverCols: nextCoverCols,
      activePreset: meta.activePreset ?? this._state.activePreset,
      localhostFallback:
        meta.localhostFallback !== undefined
          ? Boolean(meta.localhostFallback)
          : this._state.localhostFallback,
      lanPanelOpen: nextLanPanelOpen,
      lanIp: meta.lanIp ?? this._state.lanIp,
      lanPort: meta.lanPort ?? this._state.lanPort,
    };
    this._state.evalState = this.getEvaluatedState(this._state.coverCols);
    this._emit('solution', ['solution', 'evalState', 'coverCols', 'activePreset', 'lanPanelOpen']);
  }

  /**
   * Toggle LAN IP configuration drawer visibility independently of activePreset.
   */
  setLanPanelOpen(open) {
    const next = Boolean(open);
    if (next === this._state.lanPanelOpen) return;
    this._state = {
      ...this._state,
      lanPanelOpen: next,
    };
    this._emit('lanPanel', ['lanPanelOpen']);
  }

  /**
   * Solve and activate a stage configuration.
   */
  solveAndLoadStage({
    prefixA,
    prefixB,
    profileId = 'auto',
    anchorLen,
    rotation = 0,
    forceCrossBorderDark = false,
    activePreset,
    localhostFallback = false,
    lanPanelOpen,
    coverCols = 0,
    lanIp,
    lanPort,
  }) {
    const sol = solveCoverFlip({
      prefixA,
      prefixB,
      profileId,
      anchorLen,
      rotation,
      forceCrossBorderDark,
    });
    this.setStageSolution(sol, {
      activePreset,
      localhostFallback,
      lanPanelOpen,
      coverCols,
      lanIp,
      lanPort,
    });
    return sol;
  }

  /**
   * Switch stage profile while preserving current prefix pair, rotation & constraints.
   */
  switchStageProfile(profileId) {
    const sol = this._state.solution;
    if (!sol) return { ok: false, error: '当前没有已求解的二维码。' };
    const targetProfile = PROFILES[profileId];
    if (!targetProfile) {
      return { ok: false, error: `不支持的规格档位：${profileId}` };
    }
    if (sol.profileId === profileId) {
      return { ok: true, unchanged: true, solution: sol };
    }
    if (sol.prefixA.length > targetProfile.maxPrefixLen) {
      return {
        ok: false,
        error: `当前前缀长 ${sol.prefixA.length} B，超出 ${targetProfile.shortLabel} 上限（${targetProfile.maxPrefixLen} B）；可切换「离线纯文本」或「局域网 Wi-Fi」体验该档位。`,
      };
    }
    try {
      const nextSol = solveCoverFlip({
        prefixA: sol.prefixA,
        prefixB: sol.prefixB,
        profileId,
        rotation: sol.rotation,
        forceCrossBorderDark: Boolean(sol.metrics?.forceCrossBorderDark),
      });
      this.setStageSolution(nextSol, {
        coverCols: this._state.coverCols,
      });
      return { ok: true, solution: nextSol };
    } catch (err) {
      return { ok: false, error: err?.message || '规格切换求解失败。' };
    }
  }

  /**
   * Instantly set coverCols (0..7).
   */
  setCoverCols(cols) {
    const clamped = Math.max(0, Math.min(7, Math.round(Number(cols) || 0)));
    if (clamped === this._state.coverCols && this._state.evalState) return;
    this._state = {
      ...this._state,
      coverCols: clamped,
      evalState: this.getEvaluatedState(clamped),
    };
    this._emit('coverCols', ['coverCols', 'evalState']);
  }

  /**
   * Instant binary flip: 0 <-> 4 with zero intermediate frames.
   */
  toggleFlip() {
    const next = this._state.coverCols >= 4 ? 0 : 4;
    this.setCoverCols(next);
    return next;
  }

  setShowXray(enabled) {
    const next = Boolean(enabled);
    const nextHighlight = next ? this._state.highlightRole : null;
    if (next === this._state.showXray && nextHighlight === this._state.highlightRole) return;
    this._state = {
      ...this._state,
      showXray: next,
      highlightRole: nextHighlight,
    };
    this._emit('xray', ['showXray', 'highlightRole']);
  }

  setShowCoverGuide(enabled) {
    const next = Boolean(enabled);
    if (next === this._state.showCoverGuide) return;
    this._state = {
      ...this._state,
      showCoverGuide: next,
    };
    this._emit('guide', ['showCoverGuide']);
  }

  /**
   * Highlight a specific codeword role on the stage (auto-enabling X-Ray when role is non-null).
   */
  setHighlightRole(role) {
    const nextRole = role ? String(role) : null;
    const nextXray = nextRole ? true : this._state.showXray;
    if (nextRole === this._state.highlightRole && nextXray === this._state.showXray) return;
    this._state = {
      ...this._state,
      showXray: nextXray,
      highlightRole: nextRole,
    };
    this._emit('highlight', ['showXray', 'highlightRole']);
  }

  setTheme(theme, { persist = true } = {}) {
    const next = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = next;
    if (persist) {
      try {
        localStorage.setItem('coverflip-theme', next);
      } catch {
        // Ignore private browsing storage restriction
      }
    }
    this._state = {
      ...this._state,
      theme: next,
    };
    this._emit('theme', ['theme']);
  }

  updateWorkshopSnapshot(partial) {
    this._state = {
      ...this._state,
      workshopSnapshot: {
        ...this._state.workshopSnapshot,
        ...partial,
      },
    };
  }

  updatePrintSnapshot(partial) {
    this._state = {
      ...this._state,
      printSnapshot: {
        ...this._state.printSnapshot,
        ...partial,
      },
    };
  }

  /**
   * Build a read-only frozen diagnostic snapshot for window.__coverflipDebug.
   */
  buildDebugSnapshot() {
    const s = this._state;
    const sol = s.solution;
    const ev = s.evalState;

    return Object.freeze({
      bootReady: Boolean(window.__bootReady),
      theme: s.theme,
      activePreset: s.activePreset,
      localhostFallback: s.localhostFallback,
      lanPanelOpen: s.lanPanelOpen,
      quietZone: DEFAULT_QUIET_ZONE,
      coverCols: s.coverCols,
      showXray: s.showXray,
      showCoverGuide: s.showCoverGuide,
      highlightRole: s.highlightRole,
      solution: sol
        ? Object.freeze({
            profileId: sol.profileId,
            version: sol.version,
            size: sol.size,
            ecLevel: sol.ecLevel,
            rotation: sol.rotation,
            mask: sol.mask,
            prefixA: sol.prefixA,
            prefixB: sol.prefixB,
            urlA: sol.urlA,
            urlB: sol.urlB,
            anchor: sol.anchor,
            anchorLen: sol.anchorLen,
            penaltyA: sol.penaltyA,
            penaltyB: sol.penaltyB,
            solveMs: sol.solveMs,
            codewordCounts: Object.freeze({ ...sol.codewordCounts }),
            metrics: Object.freeze({
              dW_C1: sol.metrics.dW_C1,
              dW_C2: sol.metrics.dW_C2,
              dW1_C1: sol.metrics.dW1_C1,
              dW1_C2: sol.metrics.dW1_C2,
              dW2_C1: sol.metrics.dW2_C1,
              dW2_C2: sol.metrics.dW2_C2,
              marginA: sol.metrics.marginA,
              marginB: sol.metrics.marginB,
              marginOverCoverB: sol.metrics.marginOverCoverB,
              minTriggerWeight: sol.metrics.minTriggerWeight,
              collateralData: sol.metrics.collateralData,
              forceCrossBorderDark: sol.metrics.forceCrossBorderDark,
              crossBorderDarkSatisfied: sol.metrics.crossBorderDarkSatisfied,
              rank: sol.metrics.rank,
              nullDim: sol.metrics.nullDim,
            }),
          })
        : null,
      evalState: ev
        ? Object.freeze({
            coverCols: ev.coverCols,
            state: ev.state,
            decodedText: ev.decodedText,
            dA: ev.dA,
            dB: ev.dB,
            rsOk: ev.rsOk,
            rsCorrectedBytes: ev.rsCorrectedBytes,
            marginRemaining: ev.marginRemaining,
          })
        : null,
      workshop: Object.freeze({ ...s.workshopSnapshot }),
      print: Object.freeze({ ...s.printSnapshot }),
    });
  }
}

export const store = new AppStore();
