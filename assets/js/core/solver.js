/**
 * CoverFlip-QR Core Mathematical Solver & Real-Time Coverage Evaluator
 *
 * Implements all 6 audited mathematical & ISO/IEC 18004 specifications:
 * 1. Three single-block profiles: v3-m-4col, v4-l-4col, v5-l-4col (v5-L 2-col retired)
 * 2. Dynamic forced_A = CW_in_rect(c=0..5, r=r0..r1) \ T with COLLATERAL_DATA === 0 & |forced_A| <= a (+2 col over-cover immunity)
 * 3. Shared-RREF GF(2) 8r x 6L binary linear solver (high 2 bits locked to 01 => [A-Za-z_] 53/64 valid, L >= ceil(8r/6)+1, base 'a')
 * 4. Safe mask scan (excluding high-risk M:6, L:4,6) + dual-state N1–N4 Penalty optimization
 * 5. Full 1-byte data diff detection (same-high-nibble, same-low-nibble, adjacent-nibble-pair) + LOW_TRIGGER_WEIGHT warning
 * 6. Bidirectional relaxed distance assertions d_H(W', C2) <= a and d_H(W', C1) >= b + r (on both c=0..3 and c=0..5) + optional forceCrossBorderDark
 */

import { popcount8, solveF2MultiRhs } from './gf256.js';
import { rsDecode, rsEncode, rsHasError, rsSyndromes } from './rs.js';
import {
  computePenaltyScore,
  decodeByteMode,
  encodeByteMode,
  extractCodewordsFromMatrix,
  getAllowedMasks,
  getQrLayout,
  hammingDistance,
  maskBit,
  renderCodewordsToMatrix,
  rotateMatrixCW,
  rotateRectCW,
  validatePrintableAscii,
} from './qr-spec.js';

export const MODULE_ROLE = Object.freeze({
  FUNC: 0,
  SHARED: 1,
  GROUP_A: 2,
  GROUP_B: 3,
  TRIGGER: 4,
  REMAINDER: 5,
});

export const PROFILES = Object.freeze({
  'v3-m-4col': Object.freeze({
    id: 'v3-m-4col',
    label: 'v3-M 标准短链档 (29×29)',
    shortLabel: 'v3-M 29×29',
    tier: 'primary',
    version: 3,
    size: 29,
    ecLevel: 'M',
    totalCodewords: 70,
    dataCodewords: 44,
    ecCodewords: 26,
    t: 13,
    dMin: 27,
    maxPayloadBytes: 42,
    split: Object.freeze({ a: 11, b: 11, r: 5 }),
    marginA: 2,
    marginB: 2,
    coverRect: Object.freeze({ r0: 9, r1: 20, c0: 0, c1: 3 }),
    overCoverMaxCol: 5,
    minAnchorLen: 8,
    maxPrefixLen: 34,
    triggerCodewords: Object.freeze([65, 66, 67, 68, 69]),
  }),
  'v4-l-4col': Object.freeze({
    id: 'v4-l-4col',
    label: 'v4-L 中长链主力档 (33×33)',
    shortLabel: 'v4-L 33×33',
    tier: 'primary',
    version: 4,
    size: 33,
    ecLevel: 'L',
    totalCodewords: 100,
    dataCodewords: 80,
    ecCodewords: 20,
    t: 10,
    dMin: 21,
    maxPayloadBytes: 78,
    split: Object.freeze({ a: 7, b: 7, r: 7 }),
    marginA: 3,
    marginB: 3,
    coverRect: Object.freeze({ r0: 9, r1: 24, c0: 0, c1: 3 }),
    overCoverMaxCol: 5,
    minAnchorLen: 11,
    maxPrefixLen: 67,
    triggerCodewords: Object.freeze([93, 94, 95, 96, 97, 98, 99]),
  }),
  'v5-l-4col': Object.freeze({
    id: 'v5-l-4col',
    label: 'v5-L 高级超长链档 (37×37)',
    shortLabel: 'v5-L 37×37',
    tier: 'advanced',
    version: 5,
    size: 37,
    ecLevel: 'L',
    totalCodewords: 134,
    dataCodewords: 108,
    ecCodewords: 26,
    t: 13,
    dMin: 27,
    maxPayloadBytes: 106,
    split: Object.freeze({ a: 10, b: 10, r: 7 }),
    marginA: 3,
    marginB: 3,
    coverRect: Object.freeze({ r0: 9, r1: 28, c0: 0, c1: 3 }),
    overCoverMaxCol: 5,
    minAnchorLen: 11,
    maxPrefixLen: 95,
    triggerCodewords: Object.freeze([127, 128, 129, 130, 131, 132, 133]),
  }),
});

export const PROFILE_ORDER = Object.freeze(['v3-m-4col', 'v4-l-4col', 'v5-l-4col']);

/**
 * Custom error with structured metadata and clear Chinese messages.
 */
export class CoverFlipError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'CoverFlipError';
    this.code = code;
    Object.assign(this, details);
  }
}

/**
 * Recommend the smallest viable profile for a given prefix length.
 * Returns profileId or null if prefixLen exceeds all profiles (> 95 B).
 */
export function recommendProfile(prefixLen) {
  if (!Number.isInteger(prefixLen) || prefixLen < 0) return null;
  for (const id of PROFILE_ORDER) {
    if (prefixLen <= PROFILES[id].maxPrefixLen) {
      return id;
    }
  }
  return null;
}

const GEOMETRY_CACHE = new Map();

/**
 * Dynamically derive and hard-verify cover/over-cover codeword geometry from the ISO layout table.
 * Enforces COLLATERAL_DATA === 0 and |forced_A| <= a.
 */
export function computeProfileGeometry(profileId) {
  const cached = GEOMETRY_CACHE.get(profileId);
  if (cached) return cached;

  const profile = PROFILES[profileId];
  if (!profile) {
    throw new CoverFlipError(
      'INVALID_PROFILE',
      `不支持的规格档位：${profileId}（可选：${PROFILE_ORDER.join(' / ')}）。`
    );
  }

  const layout = getQrLayout(profile.version);
  const N = layout.size;
  const { r0, r1, c0, c1 } = profile.coverRect;
  const overC1 = profile.overCoverMaxCol;

  const coverBitCounts = new Map();
  const overBitCounts = new Map();
  const coverBitsByCw = new Map();
  let functionHits = 0;
  let remainderHitsInCover = 0;

  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= overC1; c++) {
      const flat = r * N + c;
      const cw = layout.moduleCwMap[flat];
      const bitPos = layout.moduleBitMap[flat];
      if (cw === -1) {
        functionHits++;
        continue;
      }
      if (cw === -2) {
        if (c <= c1) remainderHitsInCover++;
        continue;
      }
      overBitCounts.set(cw, (overBitCounts.get(cw) ?? 0) + 1);
      if (c <= c1) {
        coverBitCounts.set(cw, (coverBitCounts.get(cw) ?? 0) + 1);
        let list = coverBitsByCw.get(cw);
        if (!list) {
          list = [];
          coverBitsByCw.set(cw, list);
        }
        list.push({ r, c, cwIdx: cw, bitPos });
      }
    }
  }

  if (functionHits !== 0) {
    throw new Error(`Geometry violation in ${profileId}: cover/over-cover touches ${functionHits} function modules.`);
  }

  const touchedInOver = Array.from(overBitCounts.keys()).sort((x, y) => x - y);
  const touchedInCover = Array.from(coverBitCounts.keys()).sort((x, y) => x - y);
  const fullInCover = touchedInCover.filter((cw) => coverBitCounts.get(cw) === 8);
  const partialInCover = touchedInCover.filter((cw) => coverBitCounts.get(cw) < 8);

  const collateralData = touchedInOver.filter((cw) => cw < profile.dataCodewords);
  if (collateralData.length !== 0) {
    throw new Error(
      `Geometry violation in ${profileId}: COLLATERAL_DATA=${collateralData.length} (${collateralData.join(',')})`
    );
  }

  const triggerSet = new Set(profile.triggerCodewords);
  if (triggerSet.size !== profile.split.r) {
    throw new Error(`Profile ${profileId} trigger count mismatch.`);
  }
  for (const tCw of triggerSet) {
    if (coverBitCounts.get(tCw) !== 8) {
      throw new Error(`Profile ${profileId} trigger CW[${tCw}] is not fully contained inside coverRect.`);
    }
  }

  // Dynamic forced_A = CW_in_rect(c=0..overCoverMaxCol, r=r0..r1) \ T
  const forcedA = touchedInOver.filter((cw) => !triggerSet.has(cw));
  if (forcedA.length > profile.split.a) {
    throw new Error(
      `Geometry violation in ${profileId}: |forced_A|=${forcedA.length} exceeds split.a=${profile.split.a}`
    );
  }

  const crossBorderBits = [];
  for (const cw of partialInCover) {
    const bits = coverBitsByCw.get(cw) ?? [];
    for (const entry of bits) crossBorderBits.push(entry);
  }

  const geom = Object.freeze({
    profileId,
    coverRect: profile.coverRect,
    overCoverRect: Object.freeze({ r0, r1, c0, c1: overC1 }),
    triggerCodewords: profile.triggerCodewords,
    touchedInCover: Object.freeze(touchedInCover),
    fullInCover: Object.freeze(fullInCover),
    partialInCover: Object.freeze(partialInCover),
    touchedInOver: Object.freeze(touchedInOver),
    forcedA: Object.freeze(forcedA),
    crossBorderBits: Object.freeze(crossBorderBits),
    collateralDataCount: collateralData.length,
    remainderHitsInCover,
  });

  GEOMETRY_CACHE.set(profileId, geom);
  return geom;
}

// High 2 bits locked to 01 (0x40..0x7F); valid set = [A-Za-z_] (53/64 = 82.8125%)
const BASE_ANCHOR_CHAR_CODE = 0x61; // 'a'
const BASE_V = BASE_ANCHOR_CHAR_CODE & 0x3f; // 0x21 (33)
const VALID_ANCHOR_6BIT = new Uint8Array(64);
(function initValidAnchorTable() {
  for (let v = 0; v < 64; v++) {
    const code = 0x40 | v;
    const isUpper = code >= 0x41 && code <= 0x5a;
    const isLower = code >= 0x61 && code <= 0x7a;
    const isUnderscore = code === 0x5f;
    VALID_ANCHOR_6BIT[v] = (isUpper || isLower || isUnderscore) ? 1 : 0;
  }
})();

const SUGGESTION_CHARSET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-';

function isAllValidAnchor(vArr) {
  for (let i = 0; i < vArr.length; i++) {
    if (!VALID_ANCHOR_6BIT[vArr[i]]) return false;
  }
  return true;
}

function vArrToAnchorString(vArr) {
  const chars = new Array(vArr.length);
  for (let i = 0; i < vArr.length; i++) {
    chars[i] = String.fromCharCode(0x40 | vArr[i]);
  }
  return chars.join('');
}

function computeDeltaInfo(prefixA, prefixB, profile) {
  const dummyAnchor = 'a'.repeat(profile.minAnchorLen);
  const d1 = encodeByteMode(prefixA + dummyAnchor, profile.dataCodewords);
  const d2 = encodeByteMode(prefixB + dummyAnchor, profile.dataCodewords);
  const dXor = new Uint8Array(profile.dataCodewords);
  const diffDataIndices = [];
  for (let i = 0; i < profile.dataCodewords; i++) {
    const x = d1[i] ^ d2[i];
    dXor[i] = x;
    if (x !== 0) diffDataIndices.push(i);
  }
  if (diffDataIndices.length !== 1) {
    return { diffDataIndices, delta: null, triggerWeights: [], minTriggerWeight: 0 };
  }
  const delta = rsEncode(dXor, profile.ecCodewords);
  const triggerWeights = profile.triggerCodewords.map((j) => popcount8(delta[j]));
  const minTriggerWeight = Math.min(...triggerWeights);
  return { diffDataIndices, delta, triggerWeights, minTriggerWeight };
}

function pickMutablePosition(str) {
  const hashIdx = str.indexOf('#');
  const limit = hashIdx > 0 ? hashIdx : str.length;
  for (let i = limit - 1; i >= 0; i--) {
    const c = str[i];
    if (/[A-Za-z0-9]/.test(c)) return i;
  }
  return Math.max(0, limit - 1);
}

function buildSuggestions(prefixA, prefixB, profile) {
  const checkA = validatePrintableAscii(prefixA, '输入 A');
  if (!checkA.ok) return [];

  const targetProfile = profile ?? PROFILES[recommendProfile(prefixA.length) ?? 'v4-l-4col'];
  const canEvaluateDelta = prefixA.length <= targetProfile.maxPrefixLen;

  let pos = -1;
  if (typeof prefixB === 'string' && prefixB.length === prefixA.length) {
    for (let i = 0; i < prefixA.length; i++) {
      if (prefixA[i] !== prefixB[i]) {
        pos = i;
        break;
      }
    }
  }
  if (pos === -1) {
    pos = pickMutablePosition(prefixA);
  }

  const chA = prefixA.charCodeAt(pos);
  const hiA = chA >>> 4;
  const loA = chA & 0x0f;

  const candidates = [];
  for (let i = 0; i < SUGGESTION_CHARSET.length; i++) {
    const ch = SUGGESTION_CHARSET[i];
    const code = ch.charCodeAt(0);
    if (code === chA) continue;
    const sameHi = (code >>> 4) === hiA;
    const sameLo = (code & 0x0f) === loA;
    if (!sameHi && !sameLo) continue;

    const candB = prefixA.slice(0, pos) + ch + prefixA.slice(pos + 1);
    if (candB === prefixB) continue;

    let minTriggerWeight = null;
    if (canEvaluateDelta) {
      const info = computeDeltaInfo(prefixA, candB, targetProfile);
      if (info.diffDataIndices.length !== 1) continue;
      minTriggerWeight = info.minTriggerWeight;
    }

    candidates.push({
      prefixA,
      prefixB: candB,
      diffIndex: pos,
      charA: prefixA[pos],
      charB: ch,
      diffType: sameHi ? 'same-high-nibble' : 'same-low-nibble',
      minTriggerWeight,
      label: `${prefixA[pos]} → ${ch} (${sameHi ? '同高4位' : '同低4位'})`,
    });
  }

  candidates.sort((a, b) => {
    const wa = a.minTriggerWeight ?? 0;
    const wb = b.minTriggerWeight ?? 0;
    if (wb !== wa) return wb - wa;
    const ta = a.diffType === 'same-high-nibble' ? 1 : 0;
    const tb = b.diffType === 'same-high-nibble' ? 1 : 0;
    if (tb !== ta) return tb - ta;
    return a.charB.charCodeAt(0) - b.charB.charCodeAt(0);
  });

  return candidates.slice(0, 4);
}

/**
 * Inspect a pair of URL/text prefixes for CoverFlip-QR compatibility.
 * Never throws on user input errors; returns clear Chinese diagnostics and valid pairing suggestions.
 */
export function inspectUrlPairDiff(prefixA, prefixB, profileId = 'auto') {
  const checkA = validatePrintableAscii(prefixA, '通道 A 输入');
  if (!checkA.ok) {
    return {
      ok: false,
      code: checkA.code,
      error: checkA.error,
      suggestions: [],
      warnings: [],
    };
  }
  const checkB = validatePrintableAscii(prefixB, '通道 B 输入');
  if (!checkB.ok) {
    return {
      ok: false,
      code: checkB.code,
      error: checkB.error,
      suggestions: buildSuggestions(prefixA, '', null),
      warnings: [],
    };
  }

  const recommendedProfileId = recommendProfile(prefixA.length);
  let profile = null;
  if (!profileId || profileId === 'auto') {
    profile = recommendedProfileId ? PROFILES[recommendedProfileId] : null;
  } else {
    profile = PROFILES[profileId] ?? null;
    if (!profile) {
      return {
        ok: false,
        code: 'INVALID_PROFILE',
        error: `不支持的规格档位：${profileId}（可选：${PROFILE_ORDER.join(' / ')}）。`,
        recommendedProfileId,
        suggestions: [],
        warnings: [],
      };
    }
  }

  if (prefixA.length !== prefixB.length) {
    return {
      ok: false,
      code: 'LENGTH_MISMATCH',
      error: `两条输入必须严格等长（当前通道 A 为 ${prefixA.length} 字节，通道 B 为 ${prefixB.length} 字节）。`,
      prefixLenA: prefixA.length,
      prefixLenB: prefixB.length,
      recommendedProfileId,
      suggestions: buildSuggestions(prefixA, prefixB, profile),
      warnings: [],
    };
  }

  if (prefixA === prefixB) {
    return {
      ok: false,
      code: 'IDENTICAL_INPUTS',
      error: '通道 A 与通道 B 内容完全相同，请至少保留 1 处合法的 1 字节差分（如 /a 与 /b、A 与 B、a 与 A）。',
      prefixLen: prefixA.length,
      recommendedProfileId,
      suggestions: buildSuggestions(prefixA, prefixB, profile),
      warnings: [],
    };
  }

  if (!profile) {
    return {
      ok: false,
      code: 'CAPACITY_EXCEEDED',
      error: `输入前缀长度 ${prefixA.length} 字节已超过所有档位上限（最高 v5-L 前缀上限为 95 字节，含 11 位锚点共 106 字节）。`,
      prefixLen: prefixA.length,
      recommendedProfileId: null,
      suggestions: [],
      warnings: [],
    };
  }

  if (prefixA.length > profile.maxPrefixLen) {
    const recHint = recommendedProfileId
      ? `建议切换至 ${PROFILES[recommendedProfileId].shortLabel}。`
      : '已超过最高档位 v5-L 上限（95 字节），请缩短文本或网址。';
    return {
      ok: false,
      code: 'CAPACITY_EXCEEDED',
      error: `当前档位 ${profile.shortLabel} 净容量 ${profile.maxPayloadBytes} 字节，预留 ${profile.minAnchorLen} 位锚点后前缀上限为 ${profile.maxPrefixLen} 字节（当前 ${prefixA.length} 字节）。${recHint}`,
      profileId: profile.id,
      prefixLen: prefixA.length,
      maxPrefixLen: profile.maxPrefixLen,
      recommendedProfileId,
      suggestions: [],
      warnings: [],
    };
  }

  const diffCharIndices = [];
  for (let i = 0; i < prefixA.length; i++) {
    if (prefixA[i] !== prefixB[i]) diffCharIndices.push(i);
  }

  const deltaInfo = computeDeltaInfo(prefixA, prefixB, profile);
  const diffDataCodewordCount = deltaInfo.diffDataIndices.length;

  if (diffDataCodewordCount !== 1) {
    return {
      ok: false,
      code: 'MULTI_BYTE_DIFF',
      error: `数据区产生 ${diffDataCodewordCount} 个差分码字（CoverFlip-QR 要求严格等于 1 个）。请确保两输入等长，且仅相差 1 个同高 4 位或同低 4 位字符（如 a/b、A/B、a/A、0/1），或相邻 2 个半字节对齐字符（如 a1/bA）。`,
      profileId: profile.id,
      recommendedProfileId,
      prefixLen: prefixA.length,
      diffCharIndices,
      diffDataIndices: deltaInfo.diffDataIndices,
      diffDataCodewordCount,
      suggestions: buildSuggestions(prefixA, prefixB, profile),
      warnings: [],
    };
  }

  let diffType = 'single-byte-diff';
  if (diffCharIndices.length === 1) {
    const p = diffCharIndices[0];
    const ca = prefixA.charCodeAt(p);
    const cb = prefixB.charCodeAt(p);
    if ((ca >>> 4) === (cb >>> 4)) {
      diffType = 'same-high-nibble';
    } else if ((ca & 0x0f) === (cb & 0x0f)) {
      diffType = 'same-low-nibble';
    }
  } else if (diffCharIndices.length === 2 && diffCharIndices[1] === diffCharIndices[0] + 1) {
    diffType = 'adjacent-nibble-pair';
  }

  const warnings = [];
  if (deltaInfo.minTriggerWeight <= 1) {
    warnings.push({
      code: 'LOW_TRIGGER_WEIGHT',
      severity: 'warn',
      message: `触发区存在最小汉明重为 ${deltaInfo.minTriggerWeight} 的字节（仅 ${deltaInfo.minTriggerWeight} 个黑格区分 A/B 态），建议改用高权重字符配对以提升扫码稳定性。`,
      minTriggerWeight: deltaInfo.minTriggerWeight,
      triggerWeights: deltaInfo.triggerWeights,
    });
  }

  return {
    ok: true,
    code: 'OK',
    error: null,
    profileId: profile.id,
    recommendedProfileId,
    prefixLen: prefixA.length,
    minAnchorLen: profile.minAnchorLen,
    maxAnchorLen: profile.maxPayloadBytes - prefixA.length,
    diffType,
    diffCharIndices,
    diffDataIndices: deltaInfo.diffDataIndices,
    diffDataCodewordCount: 1,
    deltaTriggerWeights: deltaInfo.triggerWeights,
    minTriggerWeight: deltaInfo.minTriggerWeight,
    warnings,
    suggestions: buildSuggestions(prefixA, prefixB, profile),
  };
}

function hashSeed(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h || 0x9e3779b9;
}

function xorshift32(state) {
  let x = state >>> 0;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  return x >>> 0;
}

/**
 * Search the affine nullspace x0 + span(nullBasis) for an anchor where every 6-bit char is in [A-Za-z_].
 * Incorporates the #19 anti-stall fixes:
 * (1) Base char = 'a' (0x61, valid) so untouched pure-free chars are valid by default
 * (2) Sort free dimensions so pivot-touching dims come first and pure-free dims last
 * (3) Exact Gray code for nullDim <= 12; for nullDim > 12, Gray code (1024 steps) + deterministic xorshift32 fallback
 */
function searchValidAnchor(particular, nullBasis, pivotCols, freeCols, anchorLen, seedStr) {
  const baseChars = new Uint8Array(anchorLen);
  for (let u = 0; u < anchorLen; u++) {
    let delta6 = 0;
    const off = u * 6;
    for (let b = 0; b < 6; b++) {
      if (particular[off + b]) delta6 |= 1 << b;
    }
    baseChars[u] = BASE_V ^ delta6;
  }

  if (isAllValidAnchor(baseChars)) {
    return vArrToAnchorString(baseChars);
  }

  const nullDim = nullBasis.length;
  if (nullDim === 0) return null;

  const hasPivotChar = new Uint8Array(anchorLen);
  for (let i = 0; i < pivotCols.length; i++) {
    hasPivotChar[Math.floor(pivotCols[i] / 6)] = 1;
  }

  const entries = new Array(nullDim);
  for (let d = 0; d < nullDim; d++) {
    const vec = nullBasis[d];
    const packed = new Uint8Array(anchorLen);
    let pivotTouches = 0;
    for (let u = 0; u < anchorLen; u++) {
      let mask6 = 0;
      const off = u * 6;
      for (let b = 0; b < 6; b++) {
        if (vec[off + b]) mask6 |= 1 << b;
      }
      packed[u] = mask6;
      if (mask6 !== 0 && hasPivotChar[u]) pivotTouches++;
    }
    const freeChar = Math.floor(freeCols[d] / 6);
    entries[d] = {
      packed,
      pivotTouches,
      isPivotFreeChar: hasPivotChar[freeChar] ? 1 : 0,
      origIdx: d,
    };
  }

  entries.sort((a, b) => {
    const pa = a.pivotTouches > 0 ? 1 : 0;
    const pb = b.pivotTouches > 0 ? 1 : 0;
    if (pb !== pa) return pb - pa;
    if (b.isPivotFreeChar !== a.isPivotFreeChar) return b.isPivotFreeChar - a.isPivotFreeChar;
    if (b.pivotTouches !== a.pivotTouches) return b.pivotTouches - a.pivotTouches;
    return a.origIdx - b.origIdx;
  });

  const activeEntries = entries.filter((e) => e.pivotTouches > 0);
  const searchPool = activeEntries.length > 0 ? activeEntries : entries;
  const effDim = searchPool.length;

  // Phase 1: Gray code scan (exact if effDim <= 12, else 1024 steps on top 12 pivot-coupled dims)
  const grayDim = Math.min(effDim, 12);
  const maxGray = effDim <= 12 ? ((1 << grayDim) - 1) : 1024;
  const cur = new Uint8Array(baseChars);

  for (let g = 1; g <= maxGray; g++) {
    const flipBit = 31 - Math.clz32(g & -g);
    const vec = searchPool[flipBit].packed;
    for (let u = 0; u < anchorLen; u++) {
      cur[u] ^= vec[u];
    }
    if (isAllValidAnchor(cur)) {
      return vArrToAnchorString(cur);
    }
  }

  // Phase 2: Deterministic xorshift32 sampling over all active dimensions
  let rng = hashSeed(seedStr);
  const maxSamples = 4096;
  const maxFlips = Math.min(effDim, 12);
  const trial = new Uint8Array(anchorLen);

  for (let s = 0; s < maxSamples; s++) {
    trial.set(baseChars);
    if (effDim <= 24) {
      // Uniform random subset of effDim
      rng = xorshift32(rng);
      const mask = rng;
      for (let d = 0; d < effDim; d++) {
        if ((mask >>> d) & 1) {
          const vec = searchPool[d].packed;
          for (let u = 0; u < anchorLen; u++) trial[u] ^= vec[u];
        }
      }
    } else {
      // Pick 1..maxFlips random active vectors so trailing pure-free chars stay mostly untouched
      rng = xorshift32(rng);
      const flips = 1 + (rng % maxFlips);
      for (let f = 0; f < flips; f++) {
        rng = xorshift32(rng);
        const idx = rng % effDim;
        const vec = searchPool[idx].packed;
        for (let u = 0; u < anchorLen; u++) trial[u] ^= vec[u];
      }
    }
    if (isAllValidAnchor(trial)) {
      return vArrToAnchorString(trial);
    }
  }

  return null;
}

/**
 * Apply pure-white (0) cover over canonical columns c = 0..coverCols-1, rows r = r0..r1.
 */
function applyCanonicalWhiteCover(matrixCanonical, size, r0, r1, coverCols) {
  const out = new Uint8Array(matrixCanonical);
  if (coverCols <= 0) return out;
  const maxCol = Math.min(size - 1, coverCols - 1);
  for (let r = r0; r <= r1; r++) {
    const off = r * size;
    for (let c = 0; c <= maxCol; c++) {
      out[off + c] = 0;
    }
  }
  return out;
}

/**
 * Partition codewords and assemble W for a specific candidate (anchor, mask).
 */
function assembleCandidate({
  profile,
  geometry,
  layout,
  prefixA,
  prefixB,
  anchor,
  mask,
}) {
  const urlA = prefixA + anchor;
  const urlB = prefixB + anchor;
  const d1 = encodeByteMode(urlA, profile.dataCodewords);
  const d2 = encodeByteMode(urlB, profile.dataCodewords);
  const C1 = rsEncode(d1, profile.ecCodewords);
  const C2 = rsEncode(d2, profile.ecCodewords);

  const delta = new Uint8Array(profile.totalCodewords);
  const diffIndices = [];
  for (let i = 0; i < profile.totalCodewords; i++) {
    delta[i] = C1[i] ^ C2[i];
    if (delta[i] !== 0) diffIndices.push(i);
  }

  const triggerSet = new Set(geometry.triggerCodewords);
  const forcedASet = new Set(geometry.forcedA);
  const remainingDiff = diffIndices.filter((i) => !triggerSet.has(i) && !forcedASet.has(i));

  const extraACount = profile.split.a - forcedASet.size;
  const groupAIndices = [...geometry.forcedA, ...remainingDiff.slice(0, extraACount)].sort((x, y) => x - y);
  const groupBIndices = remainingDiff.slice(extraACount).sort((x, y) => x - y);
  const triggerIndices = [...geometry.triggerCodewords];

  const groupASet = new Set(groupAIndices);
  const groupBSet = new Set(groupBIndices);
  const sharedIndices = [];

  const W = new Uint8Array(profile.totalCodewords);
  for (let i = 0; i < profile.totalCodewords; i++) {
    if (triggerSet.has(i)) {
      W[i] = C1[i];
    } else if (groupASet.has(i)) {
      W[i] = C1[i];
    } else if (groupBSet.has(i)) {
      W[i] = C2[i];
    } else {
      sharedIndices.push(i);
      W[i] = C1[i];
    }
  }

  const matrixWCanonical = renderCodewordsToMatrix(W, profile.version, profile.ecLevel, mask);
  const { r0, r1, c1 } = profile.coverRect;
  const matrixW1Canonical = applyCanonicalWhiteCover(matrixWCanonical, profile.size, r0, r1, c1 + 1);
  const penaltyA = computePenaltyScore(matrixWCanonical, profile.size);
  const penaltyB = computePenaltyScore(matrixW1Canonical, profile.size);

  return {
    urlA,
    urlB,
    anchor,
    mask,
    C1,
    C2,
    W,
    delta,
    diffIndices,
    sharedIndices,
    groupAIndices,
    groupBIndices,
    triggerIndices,
    forcedAIndices: [...geometry.forcedA],
    matrixWCanonical,
    matrixW1Canonical,
    penaltyA,
    penaltyB,
    combinedPenalty: penaltyA + penaltyB,
  };
}

/**
 * Main CoverFlip-QR dual-state solver.
 *
 * @param {object} opts
 * @param {string} opts.prefixA
 * @param {string} opts.prefixB
 * @param {string} [opts.profileId='auto']
 * @param {number} [opts.anchorLen]
 * @param {number} [opts.rotation=0] - clockwise degrees: 0 | 90 | 180 | 270
 * @param {boolean} [opts.forceCrossBorderDark=false]
 */
export function solveCoverFlip({
  prefixA,
  prefixB,
  profileId = 'auto',
  anchorLen,
  rotation = 0,
  forceCrossBorderDark = false,
} = {}) {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();

  if (
    typeof rotation !== 'number' ||
    !Number.isFinite(rotation) ||
    (rotation !== 0 && rotation !== 90 && rotation !== 180 && rotation !== 270)
  ) {
    throw new CoverFlipError(
      'INVALID_ROTATION',
      `不支持的旋转角度：${rotation}（仅支持 0 / 90 / 180 / 270 度顺时针旋转）。`
    );
  }
  const rot = rotation;

  const inspection = inspectUrlPairDiff(prefixA, prefixB, profileId);
  if (!inspection.ok) {
    throw new CoverFlipError(inspection.code, inspection.error, {
      suggestions: inspection.suggestions,
      recommendedProfileId: inspection.recommendedProfileId,
    });
  }

  const resolvedProfileId = inspection.profileId;
  const profile = PROFILES[resolvedProfileId];
  const geometry = computeProfileGeometry(resolvedProfileId);
  const layout = getQrLayout(profile.version);

  const L = anchorLen === undefined || anchorLen === null ? profile.minAnchorLen : anchorLen;
  if (typeof L !== 'number' || !Number.isInteger(L) || L < profile.minAnchorLen) {
    throw new CoverFlipError(
      'ANCHOR_TOO_SHORT',
      `锚点长度 ${anchorLen} 小于 ${profile.shortLabel} 的满秩下限 ${profile.minAnchorLen}（需满足 L >= ceil(8r/6) + 1）。`
    );
  }
  if (prefixA.length + L > profile.maxPayloadBytes) {
    throw new CoverFlipError(
      'CAPACITY_EXCEEDED',
      `前缀 (${prefixA.length} B) + 锚点 (${L} B) = ${prefixA.length + L} B，超过 ${profile.shortLabel} 净容量上限 ${profile.maxPayloadBytes} B。`
    );
  }

  const P = prefixA.length;
  const k = profile.dataCodewords;
  const ec = profile.ecCodewords;
  const T = geometry.triggerCodewords;
  const rCount = T.length;

  // 1. Baseline codewords with base anchor 'a'.repeat(L)
  const baseAnchor = String.fromCharCode(BASE_ANCHOR_CHAR_CODE).repeat(L);
  const d1Base = encodeByteMode(prefixA + baseAnchor, k);
  const d2Base = encodeByteMode(prefixB + baseAnchor, k);
  const C1Base = rsEncode(d1Base, ec);
  const C2Base = rsEncode(d2Base, ec);

  const delta = new Uint8Array(profile.totalCodewords);
  for (let i = 0; i < profile.totalCodewords; i++) {
    delta[i] = C1Base[i] ^ C2Base[i];
  }

  // 2. Construct F2 coefficient matrix A: (8r [+ cb]) x 6L
  const cbConstraints = forceCrossBorderDark ? geometry.crossBorderBits : [];
  const numRows = rCount * 8 + cbConstraints.length;
  const numCols = 6 * L;
  const rowsA = Array.from({ length: numRows }, () => new Uint8Array(numCols));

  const unitData = new Uint8Array(k);
  for (let u = 0; u < L; u++) {
    const pos = P + u;
    for (let b = 0; b < 6; b++) {
      const col = u * 6 + b;
      let cwIdx;
      let byteMask;
      if (b >= 4) {
        cwIdx = pos + 1;
        byteMask = 1 << (b - 4);
      } else {
        cwIdx = pos + 2;
        byteMask = 1 << (b + 4);
      }
      unitData[cwIdx] = byteMask;
      const unitCw = rsEncode(unitData, ec);
      unitData[cwIdx] = 0;

      for (let ti = 0; ti < rCount; ti++) {
        const eccByte = unitCw[T[ti]];
        const rowOff = ti * 8;
        for (let bit = 0; bit < 8; bit++) {
          rowsA[rowOff + bit][col] = (eccByte >>> bit) & 1;
        }
      }
      for (let ci = 0; ci < cbConstraints.length; ci++) {
        const cb = cbConstraints[ci];
        rowsA[rCount * 8 + ci][col] = (unitCw[cb.cwIdx] >>> cb.bitPos) & 1;
      }
    }
  }

  // 3. Construct RHS vectors for ALL allowed (non-high-risk) masks in one batch
  const allowedMasks = getAllowedMasks(profile.ecLevel);
  const rhsList = allowedMasks.map((m) => {
    const rhs = new Uint8Array(numRows);
    const mb = layout.maskBytes[m];
    for (let ti = 0; ti < rCount; ti++) {
      const j = T[ti];
      // Need C2[j] ^ m_j === 0x00 => C1[j] === m_j ^ delta[j]
      const targetXor = C1Base[j] ^ mb[j] ^ delta[j];
      const rowOff = ti * 8;
      for (let bit = 0; bit < 8; bit++) {
        rhs[rowOff + bit] = (targetXor >>> bit) & 1;
      }
    }
    for (let ci = 0; ci < cbConstraints.length; ci++) {
      const cb = cbConstraints[ci];
      // Need physical pixel dark (1): bit(C1[cb.cwIdx], cb.bitPos) ^ maskBit(m, cb.r, cb.c) === 1
      const baseBit = (C1Base[cb.cwIdx] >>> cb.bitPos) & 1;
      const mBit = maskBit(m, cb.r, cb.c);
      rhs[rCount * 8 + ci] = baseBit ^ 1 ^ mBit;
    }
    return rhs;
  });

  // 4. Single shared Gauss-Jordan RREF across all allowed masks
  const f2Res = solveF2MultiRhs(rowsA, numCols, rhsList);

  // 5. Search valid [A-Za-z_] anchors across all allowed masks and optimize dual-state N1–N4 Penalty
  let best = null;
  const maskCandidates = [];

  for (let mi = 0; mi < allowedMasks.length; mi++) {
    const m = allowedMasks[mi];
    if (!f2Res.solvable[mi]) {
      maskCandidates.push({ mask: m, solvable: false, anchor: null, penaltyA: null, penaltyB: null });
      continue;
    }

    const anchor = searchValidAnchor(
      f2Res.particulars[mi],
      f2Res.nullBasis,
      f2Res.pivotCols,
      f2Res.freeCols,
      L,
      `${resolvedProfileId}|${prefixA}|${prefixB}|${L}|${m}|${forceCrossBorderDark ? 1 : 0}`
    );

    if (!anchor) {
      maskCandidates.push({ mask: m, solvable: true, anchor: null, penaltyA: null, penaltyB: null });
      continue;
    }

    const cand = assembleCandidate({
      profile,
      geometry,
      layout,
      prefixA,
      prefixB,
      anchor,
      mask: m,
    });

    maskCandidates.push({
      mask: m,
      solvable: true,
      anchor,
      penaltyA: cand.penaltyA,
      penaltyB: cand.penaltyB,
      combinedPenalty: cand.combinedPenalty,
    });

    if (
      !best ||
      cand.combinedPenalty < best.combinedPenalty ||
      (cand.combinedPenalty === best.combinedPenalty && cand.penaltyA < best.penaltyA) ||
      (cand.combinedPenalty === best.combinedPenalty && cand.penaltyA === best.penaltyA && cand.mask < best.mask)
    ) {
      best = cand;
    }
  }

  if (!best) {
    throw new CoverFlipError(
      'NO_VALID_ANCHOR',
      `在当前参数（${profile.shortLabel}, L=${L}）下未能找到全合法字符集 [A-Za-z_] 的锚点解，建议将锚点长度 +1 后重试。`,
      { rank: f2Res.rank, numRows, numCols }
    );
  }

  // 6. Strict mathematical & decoding hard assertions (uncovered W, covered W' c=0..3, over-covered W'' c=0..5)
  if (rsHasError(rsSyndromes(best.C1, ec)) || rsHasError(rsSyndromes(best.C2, ec))) {
    throw new Error('Internal assertion failed: C1 or C2 syndrome non-zero.');
  }
  if (best.diffIndices.length !== profile.dMin) {
    throw new Error(`Internal assertion failed: d_H(C1, C2)=${best.diffIndices.length}, expected ${profile.dMin}.`);
  }
  const mbBest = layout.maskBytes[best.mask];
  for (const j of T) {
    if ((best.C2[j] ^ mbBest[j]) !== 0) {
      throw new Error(`Internal assertion failed: trigger CW[${j}] after mask is non-white.`);
    }
  }

  const dW_C1 = hammingDistance(best.W, best.C1);
  const dW_C2 = hammingDistance(best.W, best.C2);
  const { a, b, r } = profile.split;

  if (dW_C1 !== b || dW_C1 > profile.t || dW_C2 !== a + r || dW_C2 <= profile.t) {
    throw new Error(`Internal assertion failed on W: d(W,C1)=${dW_C1}, d(W,C2)=${dW_C2}.`);
  }

  const decW = rsDecode(best.W, ec);
  if (!decW.ok || decodeByteMode(decW.codewords, k) !== best.urlA) {
    throw new Error('Internal assertion failed: uncovered W did not RS-decode to urlA.');
  }

  // Covered state W' (c=0..3)
  const W1_cw = extractCodewordsFromMatrix(best.matrixW1Canonical, profile.version, best.mask);
  const dW1_C1 = hammingDistance(W1_cw, best.C1);
  const dW1_C2 = hammingDistance(W1_cw, best.C2);

  if (dW1_C2 > a || dW1_C2 > profile.t) {
    throw new Error(`Internal assertion failed on W'(c=0..3): d(W',C2)=${dW1_C2} > a=${a}.`);
  }
  if (dW1_C1 < b + r || dW1_C1 <= profile.t) {
    throw new Error(`Internal assertion failed on W'(c=0..3): d(W',C1)=${dW1_C1} < b+r=${b + r}.`);
  }
  let crossBorderDarkSatisfied = true;
  for (const cb of geometry.crossBorderBits) {
    if (best.matrixWCanonical[cb.r * profile.size + cb.c] !== 1) {
      crossBorderDarkSatisfied = false;
    }
  }
  if (forceCrossBorderDark && (!crossBorderDarkSatisfied || dW1_C1 < b + r + 1)) {
    throw new Error(
      `Internal assertion failed: forceCrossBorderDark violated (d(W',C1)=${dW1_C1}, dark=${crossBorderDarkSatisfied}).`
    );
  }
  const decW1 = rsDecode(W1_cw, ec);
  if (!decW1.ok || decodeByteMode(decW1.codewords, k) !== best.urlB) {
    throw new Error('Internal assertion failed: covered W\'(c=0..3) did not RS-decode to urlB.');
  }

  // Over-covered state W'' (c=0..5, +2 col immunity)
  const { r0, r1 } = profile.coverRect;
  const matrixW2Canonical = applyCanonicalWhiteCover(
    best.matrixWCanonical,
    profile.size,
    r0,
    r1,
    profile.overCoverMaxCol + 1
  );
  const W2_cw = extractCodewordsFromMatrix(matrixW2Canonical, profile.version, best.mask);
  const dW2_C1 = hammingDistance(W2_cw, best.C1);
  const dW2_C2 = hammingDistance(W2_cw, best.C2);

  if (dW2_C2 > a || dW2_C2 > profile.t) {
    throw new Error(`Internal assertion failed on W''(c=0..5): d(W'',C2)=${dW2_C2} > a=${a}.`);
  }
  if (dW2_C1 < b + r || dW2_C1 <= profile.t) {
    throw new Error(`Internal assertion failed on W''(c=0..5): d(W'',C1)=${dW2_C1} < b+r=${b + r}.`);
  }
  const decW2 = rsDecode(W2_cw, ec);
  if (!decW2.ok || decodeByteMode(decW2.codewords, k) !== best.urlB) {
    throw new Error('Internal assertion failed: over-covered W\'\'(c=0..5) did not RS-decode to urlB.');
  }

  // 7. Build moduleRoles (canonical & rotated) and verify closed codeword count accounting
  const codewordRole = new Uint8Array(profile.totalCodewords);
  codewordRole.fill(MODULE_ROLE.SHARED);
  for (const idx of best.groupAIndices) codewordRole[idx] = MODULE_ROLE.GROUP_A;
  for (const idx of best.groupBIndices) codewordRole[idx] = MODULE_ROLE.GROUP_B;
  for (const idx of best.triggerIndices) codewordRole[idx] = MODULE_ROLE.TRIGGER;

  const moduleRolesCanonical = new Uint8Array(profile.size * profile.size);
  for (let flat = 0; flat < moduleRolesCanonical.length; flat++) {
    const cw = layout.moduleCwMap[flat];
    if (cw === -1) {
      moduleRolesCanonical[flat] = MODULE_ROLE.FUNC;
    } else if (cw === -2) {
      moduleRolesCanonical[flat] = MODULE_ROLE.REMAINDER;
    } else {
      moduleRolesCanonical[flat] = codewordRole[cw];
    }
  }

  const codewordCounts = {
    shared: best.sharedIndices.length,
    groupA: best.groupAIndices.length,
    groupB: best.groupBIndices.length,
    trigger: best.triggerIndices.length,
    forcedA: best.forcedAIndices.length,
    total: profile.totalCodewords,
  };
  if (
    codewordCounts.shared +
      codewordCounts.groupA +
      codewordCounts.groupB +
      codewordCounts.trigger !==
    codewordCounts.total
  ) {
    throw new Error('Internal assertion failed: codewordCounts partition does not sum to total.');
  }

  const matrixW = rotateMatrixCW(best.matrixWCanonical, profile.size, rot);
  const moduleRoles = rotateMatrixCW(moduleRolesCanonical, profile.size, rot);
  const coverRectCanonical = { ...profile.coverRect };
  const coverRectRotated = rotateRectCW(coverRectCanonical, profile.size, rot);
  const overCoverRectCanonical = { ...geometry.overCoverRect };
  const overCoverRectRotated = rotateRectCW(overCoverRectCanonical, profile.size, rot);

  const triggerWeights = T.map((j) => popcount8(best.delta[j]));
  const minTriggerWeight = Math.min(...triggerWeights);
  const warnings = [...inspection.warnings];
  if (profile.tier === 'advanced') {
    warnings.push({
      code: 'ADVANCED_DENSITY_PROFILE',
      severity: 'info',
      message: 'v5-L (37×37) 模块密度较高，建议仅用于超过 67 字节的长链，并在均匀亮光或放大尺寸下扫码。',
    });
  }

  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const solveMs = Number((t1 - t0).toFixed(3));

  return {
    ok: true,
    profileId: resolvedProfileId,
    profile,
    version: profile.version,
    size: profile.size,
    ecLevel: profile.ecLevel,
    rotation: rot,
    prefixA,
    prefixB,
    urlA: best.urlA,
    urlB: best.urlB,
    anchor: best.anchor,
    anchorLen: L,
    mask: best.mask,
    penaltyA: best.penaltyA,
    penaltyB: best.penaltyB,
    combinedPenalty: best.combinedPenalty,
    maskCandidates,
    matrixW,
    matrixWCanonical: best.matrixWCanonical,
    moduleRoles,
    moduleRolesCanonical,
    coverRectCanonical,
    coverRectRotated,
    overCoverRectCanonical,
    overCoverRectRotated,
    codewordCounts,
    codewords: {
      C1: best.C1,
      C2: best.C2,
      W: best.W,
      delta: best.delta,
      diffIndices: best.diffIndices,
      sharedIndices: best.sharedIndices,
      groupAIndices: best.groupAIndices,
      groupBIndices: best.groupBIndices,
      triggerIndices: best.triggerIndices,
      forcedAIndices: best.forcedAIndices,
      dataDiffIndex: inspection.diffDataIndices[0],
    },
    diffInfo: {
      diffType: inspection.diffType,
      diffCharIndices: inspection.diffCharIndices,
      diffDataIndices: inspection.diffDataIndices,
    },
    metrics: {
      dW_C1,
      dW_C2,
      dW1_C1,
      dW1_C2,
      dW2_C1,
      dW2_C2,
      marginA: profile.t - dW_C1,
      marginB: profile.t - dW1_C2,
      marginOverCoverB: profile.t - dW2_C2,
      minTriggerWeight,
      triggerWeights,
      collateralData: geometry.collateralDataCount,
      forceCrossBorderDark: Boolean(forceCrossBorderDark),
      crossBorderDarkSatisfied,
      rank: f2Res.rank,
      nullDim: f2Res.nullBasis.length,
    },
    solveMs,
    warnings,
  };
}

/**
 * Evaluate the QR matrix under a virtual white cover of width `coverCols` (0..7).
 * Applies pure white onto the rotated matrix, inverse-rotates, extracts codewords,
 * and runs real Berlekamp-Massey + Chien + Forney RS decoding.
 *
 * @param {object} solution - output of solveCoverFlip
 * @param {number} coverCols - integer in 0..7 (0=uncovered, 1..3=transition, 4=B, 5..6=+2 over-cover B, 7=timing collision)
 */
export function evaluateCoveredState(solution, coverCols = 0) {
  if (!solution || !solution.matrixW || !solution.profile) {
    throw new CoverFlipError('INVALID_SOLUTION', '无效的 solution 对象，无法评估遮挡态。');
  }

  if (
    typeof coverCols !== 'number' ||
    !Number.isFinite(coverCols) ||
    !Number.isInteger(coverCols) ||
    coverCols < 0 ||
    coverCols > 7
  ) {
    throw new CoverFlipError(
      'INVALID_COVER_COLS',
      `coverCols 必须为 0..7 的整数（当前：${coverCols}）。`
    );
  }
  const cols = coverCols;

  const { profile, size, rotation, mask, coverRectCanonical } = solution;
  const matrixCovered = new Uint8Array(solution.matrixW);
  let coverBoxCanonical = null;
  let coverBoxRotated = null;

  if (cols > 0) {
    coverBoxCanonical = {
      r0: coverRectCanonical.r0,
      r1: coverRectCanonical.r1,
      c0: 0,
      c1: cols - 1,
    };
    coverBoxRotated = rotateRectCW(coverBoxCanonical, size, rotation);
    for (let r = coverBoxRotated.r0; r <= coverBoxRotated.r1; r++) {
      const off = r * size;
      for (let c = coverBoxRotated.c0; c <= coverBoxRotated.c1; c++) {
        matrixCovered[off + c] = 0;
      }
    }
  }

  // Inverse rotate back to canonical orientation to extract codewords
  const invRot = (360 - rotation) % 360;
  const canonicalCovered = rotateMatrixCW(matrixCovered, size, invRot);
  const readCw = extractCodewordsFromMatrix(canonicalCovered, profile.version, mask);
  const dA = hammingDistance(readCw, solution.codewords.C1);
  const dB = hammingDistance(readCw, solution.codewords.C2);

  // Col 6 (coverCols >= 7) overwrites vertical Timing Pattern => scanner grid synchronization fails
  if (cols >= 7) {
    return {
      coverCols: cols,
      state: 'TIMING_COLLISION',
      decodedText: null,
      dA,
      dB,
      rsOk: false,
      rsCorrectedBytes: 0,
      marginRemaining: 0,
      matrixCovered,
      coverBoxRotated,
    };
  }

  const rsRes = rsDecode(readCw, profile.ecCodewords);
  if (!rsRes.ok) {
    return {
      coverCols: cols,
      state: 'DEAD_ZONE',
      decodedText: null,
      dA,
      dB,
      rsOk: false,
      rsCorrectedBytes: 0,
      marginRemaining: 0,
      matrixCovered,
      coverBoxRotated,
    };
  }

  const decodedText = decodeByteMode(rsRes.codewords, profile.dataCodewords);
  let state = 'DEAD_ZONE';
  let marginRemaining = 0;

  if (decodedText === solution.urlA) {
    state = 'A';
    marginRemaining = Math.max(0, profile.t - dA);
  } else if (decodedText === solution.urlB) {
    state = 'B';
    marginRemaining = Math.max(0, profile.t - dB);
  }

  return {
    coverCols: cols,
    state,
    decodedText,
    dA,
    dB,
    rsOk: state === 'A' || state === 'B',
    rsCorrectedBytes: rsRes.correctedCount,
    marginRemaining,
    matrixCovered,
    coverBoxRotated,
  };
}
