/**
 * ISO/IEC 18004 QR Code specification kernel for single-block versions v3-M, v4-L, v5-L:
 * - Matrix layout & bit coordinate cache
 * - Format Info BCH(15, 5) ^ 0x5412 codec + high-risk mask blacklist (M:6, L:4,6)
 * - 8 standard mask functions + mandatory 7-bit Remainder Mask XOR (§7.8.2)
 * - N1–N4 Penalty Score evaluation (§7.8.3.1)
 * - Four-way clockwise matrix/rect rotation (0 / 90 / 180 / 270 deg)
 * - Printable-ASCII Byte mode encoder & decoder
 */

import { popcount8 } from './gf256.js';

export const VERSION_SPECS = Object.freeze({
  3: Object.freeze({
    version: 3,
    size: 29,
    alignmentCenters: Object.freeze([6, 22]),
    totalCodewords: 70,
    remainderBits: 7,
    ecLevels: Object.freeze({
      M: Object.freeze({
        ecLevel: 'M',
        totalCodewords: 70,
        dataCodewords: 44,
        ecCodewords: 26,
        maxPayloadBytes: 42,
        t: 13,
        dMin: 27,
      }),
    }),
  }),
  4: Object.freeze({
    version: 4,
    size: 33,
    alignmentCenters: Object.freeze([6, 26]),
    totalCodewords: 100,
    remainderBits: 7,
    ecLevels: Object.freeze({
      L: Object.freeze({
        ecLevel: 'L',
        totalCodewords: 100,
        dataCodewords: 80,
        ecCodewords: 20,
        maxPayloadBytes: 78,
        t: 10,
        dMin: 21,
      }),
    }),
  }),
  5: Object.freeze({
    version: 5,
    size: 37,
    alignmentCenters: Object.freeze([6, 30]),
    totalCodewords: 134,
    remainderBits: 7,
    ecLevels: Object.freeze({
      L: Object.freeze({
        ecLevel: 'L',
        totalCodewords: 134,
        dataCodewords: 108,
        ecCodewords: 26,
        maxPayloadBytes: 106,
        t: 13,
        dMin: 27,
      }),
    }),
  }),
});

export const EC_LEVEL_BITS = Object.freeze({
  L: 0b01,
  M: 0b00,
  Q: 0b11,
  H: 0b10,
});

export const FORMAT_XOR_MASK = 0x5412;
export const FORMAT_BCH_GEN = 0x537;

/**
 * High-risk masks under +2 column over-cover (c=0..5) + 1-row upward slip touching (8,0..5):
 * Copy 1 BCH(15,5) misdecodes into a wrong valid codeword at distance 3:
 * - M:6 -> Q:5
 * - L:4 -> H:7
 * - L:6 -> H:5
 */
export const FORBIDDEN_MASKS = Object.freeze({
  M: Object.freeze([6]),
  L: Object.freeze([4, 6]),
  Q: Object.freeze([]),
  H: Object.freeze([]),
});

export function isHighRiskFormatMask(ecLevel, mask) {
  const list = FORBIDDEN_MASKS[ecLevel];
  return Array.isArray(list) ? list.includes(mask) : false;
}

export function getAllowedMasks(ecLevel) {
  const forbidden = new Set(FORBIDDEN_MASKS[ecLevel] ?? []);
  const out = [];
  for (let m = 0; m < 8; m++) {
    if (!forbidden.has(m)) out.push(m);
  }
  return out;
}

/**
 * Encode 15-bit Format Information: BCH(15, 5) XOR 0x5412.
 * Bit 14 is MSB, bit 0 is LSB.
 */
export function encodeFormatInfo(ecLevel, mask) {
  const ecBits = EC_LEVEL_BITS[ecLevel];
  if (ecBits === undefined) {
    throw new RangeError(`Unsupported EC level: ${ecLevel}`);
  }
  if (!Number.isInteger(mask) || mask < 0 || mask > 7) {
    throw new RangeError(`Invalid QR mask: ${mask}`);
  }
  const data5 = (ecBits << 3) | mask;
  let rem = data5 << 10;
  for (let bit = 14; bit >= 10; bit--) {
    if ((rem >>> bit) & 1) {
      rem ^= FORMAT_BCH_GEN << (bit - 10);
    }
  }
  return ((data5 << 10) | rem) ^ FORMAT_XOR_MASK;
}

const ALL_FORMAT_ENTRIES = (() => {
  const entries = [];
  for (const ecLevel of ['L', 'M', 'Q', 'H']) {
    for (let mask = 0; mask < 8; mask++) {
      entries.push({
        ecLevel,
        mask,
        bits: encodeFormatInfo(ecLevel, mask),
      });
    }
  }
  return Object.freeze(entries);
})();

function popcount15(x) {
  return popcount8(x & 0xff) + popcount8((x >>> 8) & 0x7f);
}

/**
 * Standard hard-decision BCH(15, 5) format info decoder (corrects up to 3 bit errors).
 */
export function decodeFormatInfo(bits15) {
  const masked = bits15 & 0x7fff;
  let best = null;
  let bestDist = 16;
  for (let i = 0; i < ALL_FORMAT_ENTRIES.length; i++) {
    const entry = ALL_FORMAT_ENTRIES[i];
    const dist = popcount15(masked ^ entry.bits);
    if (dist < bestDist) {
      bestDist = dist;
      best = entry;
      if (dist === 0) break;
    }
  }
  if (best && bestDist <= 3) {
    return {
      ok: true,
      ecLevel: best.ecLevel,
      mask: best.mask,
      distance: bestDist,
      expectedBits: best.bits,
    };
  }
  return {
    ok: false,
    ecLevel: null,
    mask: -1,
    distance: bestDist,
    expectedBits: -1,
  };
}

/**
 * Standard ISO/IEC 18004 mask functions (0..7). Returns 0 or 1.
 */
export function maskBit(mask, r, c) {
  switch (mask) {
    case 0: return ((r + c) % 2 === 0) ? 1 : 0;
    case 1: return (r % 2 === 0) ? 1 : 0;
    case 2: return (c % 3 === 0) ? 1 : 0;
    case 3: return ((r + c) % 3 === 0) ? 1 : 0;
    case 4: return ((Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0) ? 1 : 0;
    case 5: return (((r * c) % 2) + ((r * c) % 3) === 0) ? 1 : 0;
    case 6: return ((((r * c) % 2) + ((r * c) % 3)) % 2 === 0) ? 1 : 0;
    case 7: return ((((r + c) % 2) + ((r * c) % 3)) % 2 === 0) ? 1 : 0;
    default:
      throw new RangeError(`Invalid QR mask: ${mask}`);
  }
}

/**
 * Format Info Copy 1 coordinates (bit 14 MSB down to bit 0 LSB).
 */
export function getFormatCoordsCopy1() {
  return [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5],
    [8, 7], [8, 8], [7, 8],
    [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
}

/**
 * Format Info Copy 2 coordinates (bit 14 MSB down to bit 0 LSB).
 */
export function getFormatCoordsCopy2(size) {
  return [
    [size - 1, 8], [size - 2, 8], [size - 3, 8], [size - 4, 8],
    [size - 5, 8], [size - 6, 8], [size - 7, 8],
    [8, size - 8], [8, size - 7], [8, size - 6], [8, size - 5],
    [8, size - 4], [8, size - 3], [8, size - 2], [8, size - 1],
  ];
}

const LAYOUT_CACHE = new Map();

/**
 * Build and cache the exact ISO/IEC 18004 module placement map for version 3, 4, or 5.
 */
export function getQrLayout(version) {
  const cached = LAYOUT_CACHE.get(version);
  if (cached) return cached;

  const spec = VERSION_SPECS[version];
  if (!spec) {
    throw new RangeError(`Unsupported QR version: ${version}`);
  }

  const N = spec.size;
  const isFunction = new Uint8Array(N * N);
  const baseMatrix = new Uint8Array(N * N);

  const setFunc = (r, c, dark) => {
    if (r < 0 || r >= N || c < 0 || c >= N) return;
    const idx = r * N + c;
    isFunction[idx] = 1;
    baseMatrix[idx] = dark ? 1 : 0;
  };

  // 1. Finder patterns (7x7) + 1-module white separators
  const drawFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= N || c < 0 || c >= N) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const isDark = inOuter && (
          dr === 0 || dr === 6 || dc === 0 || dc === 6 ||
          (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)
        );
        setFunc(r, c, isDark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, N - 7);
  drawFinder(N - 7, 0);

  // 2. Timing patterns (row 6 and col 6 between separators)
  for (let i = 8; i <= N - 9; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // 3. Alignment patterns (skipping centers overlapping finder patterns)
  const centers = spec.alignmentCenters;
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      const cr = centers[i];
      const cc = centers[j];
      const overlapsFinder =
        (cr <= 8 && cc <= 8) ||
        (cr <= 8 && cc >= N - 8) ||
        (cr >= N - 8 && cc <= 8);
      if (overlapsFinder) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(cr + dr, cc + dc, dist !== 1);
        }
      }
    }
  }

  // 4. Reserve Format Info Copy 1 & Copy 2 and set always-dark module
  const formatCoords1 = getFormatCoordsCopy1();
  const formatCoords2 = getFormatCoordsCopy2(N);
  for (const [r, c] of formatCoords1) setFunc(r, c, false);
  for (const [r, c] of formatCoords2) setFunc(r, c, false);
  setFunc(4 * version + 9, 8, true);

  // 5. Zig-zag encoding region traversal
  const totalBitsNeeded = spec.totalCodewords * 8;
  const cwCoords = Array.from({ length: spec.totalCodewords }, () => new Array(8));
  const remainderCoords = [];
  const moduleCwMap = new Int16Array(N * N);
  const moduleBitMap = new Int8Array(N * N);
  moduleCwMap.fill(-1);
  moduleBitMap.fill(-1);

  let bitIdx = 0;
  let goingUp = true;
  for (let col = N - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < N; step++) {
      const r = goingUp ? (N - 1 - step) : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        const flat = r * N + c;
        if (isFunction[flat]) continue;
        if (bitIdx < totalBitsNeeded) {
          const cwIdx = bitIdx >>> 3;
          const bitPos = 7 - (bitIdx & 7); // 7 = MSB, 0 = LSB
          cwCoords[cwIdx][7 - bitPos] = [r, c];
          moduleCwMap[flat] = cwIdx;
          moduleBitMap[flat] = bitPos;
        } else {
          remainderCoords.push([r, c]);
          moduleCwMap[flat] = -2; // Remainder marker
          moduleBitMap[flat] = -1;
        }
        bitIdx++;
      }
    }
    goingUp = !goingUp;
  }

  if (bitIdx !== totalBitsNeeded + spec.remainderBits) {
    throw new Error(
      `ISO layout bit count mismatch for v${version}: got ${bitIdx}, expected ${totalBitsNeeded + spec.remainderBits}`
    );
  }

  // 6. Precompute per-mask byte XOR tables and 7-bit remainder mask values
  const maskBytes = new Array(8);
  const remainderMaskBits = new Array(8);
  for (let m = 0; m < 8; m++) {
    const mb = new Uint8Array(spec.totalCodewords);
    for (let cw = 0; cw < spec.totalCodewords; cw++) {
      let byte = 0;
      const coords = cwCoords[cw];
      for (let b = 0; b < 8; b++) {
        const [r, c] = coords[b];
        if (maskBit(m, r, c)) {
          byte |= 1 << (7 - b);
        }
      }
      mb[cw] = byte;
    }
    maskBytes[m] = mb;

    const rmb = new Uint8Array(spec.remainderBits);
    for (let i = 0; i < spec.remainderBits; i++) {
      const [r, c] = remainderCoords[i];
      rmb[i] = maskBit(m, r, c);
    }
    remainderMaskBits[m] = rmb;
  }

  const layout = Object.freeze({
    version,
    size: N,
    totalCodewords: spec.totalCodewords,
    remainderBits: spec.remainderBits,
    isFunction,
    baseMatrix,
    formatCoords1,
    formatCoords2,
    cwCoords,
    remainderCoords,
    moduleCwMap,
    moduleBitMap,
    maskBytes,
    remainderMaskBits,
  });

  LAYOUT_CACHE.set(version, layout);
  return layout;
}

/**
 * Validate printable ASCII only (0x20..0x7E). Returns { ok, error, badIndex, badCode }.
 */
export function validatePrintableAscii(text, label = '输入') {
  if (typeof text !== 'string') {
    return {
      ok: false,
      code: 'INVALID_TYPE',
      error: `${label}必须为字符串。`,
      badIndex: -1,
      badCode: -1,
    };
  }
  if (text.length === 0) {
    return {
      ok: false,
      code: 'EMPTY_INPUT',
      error: `${label}不能为空。`,
      badIndex: -1,
      badCode: -1,
    };
  }
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) {
      return {
        ok: false,
        code: 'NON_ASCII',
        error: `${label}包含非可打印 ASCII 字符（位置 ${i}，码点 U+${code.toString(16).toUpperCase().padStart(4, '0')}）。当前仅支持可打印 ASCII（0x20–0x7E）。`,
        badIndex: i,
        badCode: code,
      };
    }
  }
  return { ok: true, error: null, badIndex: -1, badCode: -1 };
}

/**
 * ISO/IEC 18004 Byte mode encoder (versions 1..9: 4-bit mode 0100 + 8-bit length).
 */
export function encodeByteMode(text, dataCodewords) {
  const check = validatePrintableAscii(text, '载荷文本');
  if (!check.ok) {
    throw new RangeError(check.error);
  }
  const maxBytes = dataCodewords - 2;
  if (text.length > maxBytes) {
    throw new RangeError(
      `载荷长度 ${text.length} 字节超过 Byte 模式上限 ${maxBytes} 字节。`
    );
  }

  const len = text.length;
  const out = new Uint8Array(dataCodewords);

  // CW[0] = 0100 | (len >> 4)
  out[0] = 0x40 | ((len >>> 4) & 0x0f);
  // CW[1] = ((len & 0x0F) << 4) | (bytes[0] >> 4)
  out[1] = ((len & 0x0f) << 4) | (len > 0 ? (text.charCodeAt(0) >>> 4) : 0);

  for (let i = 2; i <= len; i++) {
    const prevLow = text.charCodeAt(i - 2) & 0x0f;
    const curHigh = text.charCodeAt(i - 1) >>> 4;
    out[i] = (prevLow << 4) | curHigh;
  }

  // CW[len + 1] = ((bytes[len - 1] & 0x0F) << 4) | 0000 (4-bit terminator)
  if (len > 0) {
    out[len + 1] = (text.charCodeAt(len - 1) & 0x0f) << 4;
  }

  // Alternating pad codewords 0xEC, 0x11
  let padToggle = 0;
  for (let i = len + 2; i < dataCodewords; i++) {
    out[i] = padToggle === 0 ? 0xec : 0x11;
    padToggle ^= 1;
  }

  return out;
}

/**
 * ISO/IEC 18004 Byte mode decoder (versions 1..9).
 * Returns decoded ASCII string or null if malformed.
 */
export function decodeByteMode(codewords, dataCodewords) {
  if (!codewords || codewords.length < dataCodewords) return null;
  const mode = (codewords[0] >>> 4) & 0x0f;
  if (mode !== 0x04) return null;

  const len = ((codewords[0] & 0x0f) << 4) | ((codewords[1] >>> 4) & 0x0f);
  if (len > dataCodewords - 2) return null;

  const chars = new Array(len);
  for (let p = 0; p < len; p++) {
    const byte = ((codewords[p + 1] & 0x0f) << 4) | ((codewords[p + 2] >>> 4) & 0x0f);
    if (byte < 0x20 || byte > 0x7e) return null;
    chars[p] = String.fromCharCode(byte);
  }
  return chars.join('');
}

/**
 * Render canonical (unrotated) QR matrix from full codewords + mask.
 * Strictly applies Mask XOR to both all codeword modules AND all 7 remainder bits (ISO/IEC 18004 §7.8.2).
 */
export function renderCodewordsToMatrix(codewords, version, ecLevel, mask) {
  const layout = getQrLayout(version);
  if (codewords.length !== layout.totalCodewords) {
    throw new RangeError(
      `Codeword count mismatch for v${version}: got ${codewords.length}, expected ${layout.totalCodewords}`
    );
  }

  const N = layout.size;
  const matrix = new Uint8Array(layout.baseMatrix);

  // Format Info Copy 1 & Copy 2
  const formatBits = encodeFormatInfo(ecLevel, mask);
  for (let i = 0; i < 15; i++) {
    const bitVal = (formatBits >>> (14 - i)) & 1;
    const [r1, c1] = layout.formatCoords1[i];
    const [r2, c2] = layout.formatCoords2[i];
    matrix[r1 * N + c1] = bitVal;
    matrix[r2 * N + c2] = bitVal;
  }

  // Codewords XOR Mask
  const mb = layout.maskBytes[mask];
  for (let cw = 0; cw < layout.totalCodewords; cw++) {
    const physByte = codewords[cw] ^ mb[cw];
    const coords = layout.cwCoords[cw];
    for (let b = 0; b < 8; b++) {
      const [r, c] = coords[b];
      matrix[r * N + c] = (physByte >>> (7 - b)) & 1;
    }
  }

  // 7-bit Remainder (value 0) MUST undergo Mask XOR (§7.8.2)
  const rmb = layout.remainderMaskBits[mask];
  for (let i = 0; i < layout.remainderBits; i++) {
    const [r, c] = layout.remainderCoords[i];
    matrix[r * N + c] = rmb[i];
  }

  return matrix;
}

/**
 * Read codewords back from a canonical (unrotated) QR matrix given known mask.
 */
export function extractCodewordsFromMatrix(matrix, version, mask) {
  const layout = getQrLayout(version);
  const N = layout.size;
  const mb = layout.maskBytes[mask];
  const out = new Uint8Array(layout.totalCodewords);

  for (let cw = 0; cw < layout.totalCodewords; cw++) {
    const coords = layout.cwCoords[cw];
    let physByte = 0;
    for (let b = 0; b < 8; b++) {
      const [r, c] = coords[b];
      if (matrix[r * N + c] & 1) {
        physByte |= 1 << (7 - b);
      }
    }
    out[cw] = physByte ^ mb[cw];
  }
  return out;
}

/**
 * Read raw 15-bit Format Info from Copy 1 and Copy 2 of a canonical matrix.
 */
export function readFormatBitsFromMatrix(matrix, version) {
  const layout = getQrLayout(version);
  const N = layout.size;
  let bits1 = 0;
  let bits2 = 0;
  for (let i = 0; i < 15; i++) {
    const [r1, c1] = layout.formatCoords1[i];
    const [r2, c2] = layout.formatCoords2[i];
    bits1 = (bits1 << 1) | (matrix[r1 * N + c1] & 1);
    bits2 = (bits2 << 1) | (matrix[r2 * N + c2] & 1);
  }
  return {
    copy1Bits: bits1,
    copy2Bits: bits2,
    copy1Decoded: decodeFormatInfo(bits1),
    copy2Decoded: decodeFormatInfo(bits2),
  };
}

/**
 * ISO/IEC 18004 §7.8.3.1 N1–N4 Penalty Score breakdown.
 */
export function computePenaltyBreakdown(matrix, size) {
  let n1 = 0;
  let n2 = 0;
  let n3 = 0;
  let darkCount = 0;

  // N1 (rows) + N3 (rows) + dark count
  for (let r = 0; r < size; r++) {
    const rowOff = r * size;
    let runVal = matrix[rowOff] & 1;
    let runLen = 1;
    darkCount += runVal;

    for (let c = 1; c < size; c++) {
      const v = matrix[rowOff + c] & 1;
      darkCount += v;
      if (v === runVal) {
        runLen++;
      } else {
        if (runLen >= 5) n1 += 3 + (runLen - 5);
        runVal = v;
        runLen = 1;
      }
    }
    if (runLen >= 5) n1 += 3 + (runLen - 5);

    // N3 horizontal: 10111010000 or 00001011101
    for (let c = 0; c <= size - 11; c++) {
      const o = rowOff + c;
      if (
        matrix[o] === 1 && matrix[o + 1] === 0 && matrix[o + 2] === 1 &&
        matrix[o + 3] === 1 && matrix[o + 4] === 1 && matrix[o + 5] === 0 &&
        matrix[o + 6] === 1 && matrix[o + 7] === 0 && matrix[o + 8] === 0 &&
        matrix[o + 9] === 0 && matrix[o + 10] === 0
      ) {
        n3 += 40;
      }
      if (
        matrix[o] === 0 && matrix[o + 1] === 0 && matrix[o + 2] === 0 &&
        matrix[o + 3] === 0 && matrix[o + 4] === 1 && matrix[o + 5] === 0 &&
        matrix[o + 6] === 1 && matrix[o + 7] === 1 && matrix[o + 8] === 1 &&
        matrix[o + 9] === 0 && matrix[o + 10] === 1
      ) {
        n3 += 40;
      }
    }
  }

  // N1 (cols) + N3 (cols)
  for (let c = 0; c < size; c++) {
    let runVal = matrix[c] & 1;
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      const v = matrix[r * size + c] & 1;
      if (v === runVal) {
        runLen++;
      } else {
        if (runLen >= 5) n1 += 3 + (runLen - 5);
        runVal = v;
        runLen = 1;
      }
    }
    if (runLen >= 5) n1 += 3 + (runLen - 5);

    for (let r = 0; r <= size - 11; r++) {
      const o0 = r * size + c;
      if (
        matrix[o0] === 1 && matrix[o0 + size] === 0 && matrix[o0 + 2 * size] === 1 &&
        matrix[o0 + 3 * size] === 1 && matrix[o0 + 4 * size] === 1 && matrix[o0 + 5 * size] === 0 &&
        matrix[o0 + 6 * size] === 1 && matrix[o0 + 7 * size] === 0 && matrix[o0 + 8 * size] === 0 &&
        matrix[o0 + 9 * size] === 0 && matrix[o0 + 10 * size] === 0
      ) {
        n3 += 40;
      }
      if (
        matrix[o0] === 0 && matrix[o0 + size] === 0 && matrix[o0 + 2 * size] === 0 &&
        matrix[o0 + 3 * size] === 0 && matrix[o0 + 4 * size] === 1 && matrix[o0 + 5 * size] === 0 &&
        matrix[o0 + 6 * size] === 1 && matrix[o0 + 7 * size] === 1 && matrix[o0 + 8 * size] === 1 &&
        matrix[o0 + 9 * size] === 0 && matrix[o0 + 10 * size] === 1
      ) {
        n3 += 40;
      }
    }
  }

  // N2: 2x2 uniform blocks
  for (let r = 0; r < size - 1; r++) {
    const off0 = r * size;
    const off1 = off0 + size;
    for (let c = 0; c < size - 1; c++) {
      const v = matrix[off0 + c];
      if (v === matrix[off0 + c + 1] && v === matrix[off1 + c] && v === matrix[off1 + c + 1]) {
        n2 += 3;
      }
    }
  }

  // N4: dark module balance (45%-55% => 0, each extra 5% band => +10)
  const total = size * size;
  const k = Math.max(0, Math.ceil(Math.abs(darkCount * 20 - total * 10) / total) - 1);
  const n4 = k * 10;

  return {
    total: n1 + n2 + n3 + n4,
    n1,
    n2,
    n3,
    n4,
  };
}

export function computePenaltyScore(matrix, size) {
  return computePenaltyBreakdown(matrix, size).total;
}

/**
 * Rotate a coordinate (r, c) clockwise by 0, 90, 180, or 270 degrees.
 */
export function rotateCoordCW(r, c, size, rotation) {
  const rot = ((rotation % 360) + 360) % 360;
  switch (rot) {
    case 0: return [r, c];
    case 90: return [c, size - 1 - r];
    case 180: return [size - 1 - r, size - 1 - c];
    case 270: return [size - 1 - c, r];
    default:
      throw new RangeError(`Rotation must be 0, 90, 180, or 270; got ${rotation}`);
  }
}

/**
 * Rotate a flat N x N Uint8Array matrix clockwise by 0, 90, 180, or 270 degrees.
 */
export function rotateMatrixCW(matrix, size, rotation) {
  const rot = ((rotation % 360) + 360) % 360;
  if (rot === 0) return new Uint8Array(matrix);
  if (rot !== 90 && rot !== 180 && rot !== 270) {
    throw new RangeError(`Rotation must be 0, 90, 180, or 270; got ${rotation}`);
  }
  const out = new Uint8Array(size * size);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      let nr, nc;
      if (rot === 90) {
        nr = c;
        nc = size - 1 - r;
      } else if (rot === 180) {
        nr = size - 1 - r;
        nc = size - 1 - c;
      } else {
        nr = size - 1 - c;
        nc = r;
      }
      out[nr * size + nc] = matrix[r * size + c];
    }
  }
  return out;
}

/**
 * Rotate an inclusive module rectangle { r0, r1, c0, c1 } clockwise by 0, 90, 180, or 270 degrees.
 */
export function rotateRectCW(rect, size, rotation) {
  if (!rect) return null;
  const corners = [
    rotateCoordCW(rect.r0, rect.c0, size, rotation),
    rotateCoordCW(rect.r0, rect.c1, size, rotation),
    rotateCoordCW(rect.r1, rect.c0, size, rotation),
    rotateCoordCW(rect.r1, rect.c1, size, rotation),
  ];
  let r0 = size;
  let r1 = -1;
  let c0 = size;
  let c1 = -1;
  for (const [r, c] of corners) {
    if (r < r0) r0 = r;
    if (r > r1) r1 = r;
    if (c < c0) c0 = c;
    if (c > c1) c1 = c;
  }
  return { r0, r1, c0, c1 };
}

export function hammingDistance(a, b) {
  if (a.length !== b.length) {
    throw new RangeError(`Hamming distance length mismatch: ${a.length} vs ${b.length}`);
  }
  let dist = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) dist++;
  }
  return dist;
}
