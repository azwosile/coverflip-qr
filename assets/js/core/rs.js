/**
 * Standard ISO/IEC 18004 Reed-Solomon RS(n, k) codec over GF(256) (0x11D):
 * - Systematic encoding with generator g(x) = prod_{i=0..ec-1} (x - alpha^i), fcr = 0
 * - Syndrome computation
 * - Hard-decision Berlekamp-Massey + Chien search + Forney error evaluator decoder
 */

import { GF_EXP, GF_LOG, gfDiv, gfMul, gfPolyMul } from './gf256.js';

const GEN_CACHE = new Map();

/**
 * Compute/cache QR RS generator polynomial g(x) = prod_{i=0}^{ecCount-1} (x + alpha^i)
 * in descending power order (length ecCount + 1, g[0] === 1).
 */
export function rsGeneratorPoly(ecCount) {
  if (!Number.isInteger(ecCount) || ecCount < 1 || ecCount > 254) {
    throw new RangeError(`Invalid RS ecCount: ${ecCount}`);
  }
  const cached = GEN_CACHE.get(ecCount);
  if (cached) return cached;

  let g = new Uint8Array([1]);
  for (let i = 0; i < ecCount; i++) {
    g = gfPolyMul(g, new Uint8Array([1, GF_EXP[i]]));
  }
  GEN_CACHE.set(ecCount, g);
  return g;
}

/**
 * Systematic RS encoding: returns Uint8Array of length data.length + ecCount = [data | ecc].
 */
export function rsEncode(data, ecCount) {
  if (!data || typeof data.length !== 'number') {
    throw new TypeError('Invalid RS data input');
  }
  const k = data.length;
  const gen = rsGeneratorPoly(ecCount);
  if (k + ecCount > 255) {
    throw new RangeError(`RS codeword length ${k + ecCount} exceeds GF(256) limit 255`);
  }
  const out = new Uint8Array(k + ecCount);
  out.set(data, 0);

  for (let i = 0; i < k; i++) {
    const factor = out[i];
    if (factor !== 0) {
      const logF = GF_LOG[factor];
      for (let j = 1; j <= ecCount; j++) {
        const gj = gen[j];
        if (gj !== 0) {
          out[i + j] ^= GF_EXP[logF + GF_LOG[gj]];
        }
      }
    }
  }
  out.set(data, 0);
  return out;
}

/**
 * Compute syndromes S_j = R(alpha^j) for j = 0 .. ecCount - 1,
 * where R(x) = sum_{i=0}^{n-1} received[i] * x^{n - 1 - i}.
 */
export function rsSyndromes(codewords, ecCount) {
  const syndromes = new Uint8Array(ecCount);
  const n = codewords.length;
  for (let j = 0; j < ecCount; j++) {
    const alphaJ = GF_EXP[j];
    let acc = 0;
    for (let i = 0; i < n; i++) {
      acc = gfMul(acc, alphaJ) ^ codewords[i];
    }
    syndromes[j] = acc;
  }
  return syndromes;
}

export function rsHasError(syndromes) {
  for (let i = 0; i < syndromes.length; i++) {
    if (syndromes[i] !== 0) return true;
  }
  return false;
}

/**
 * Standard hard-decision RS decoder (Berlekamp-Massey + Chien search + Forney).
 * Error-only decoding up to t = floor(ecCount / 2) symbol errors.
 *
 * @param {Uint8Array|Array<number>} received - codeword of length n = k + ecCount
 * @param {number} ecCount - number of ECC symbols
 * @returns {{
 *   ok: boolean,
 *   codewords: Uint8Array | null,
 *   correctedCount: number,
 *   errorPositions: number[],
 *   syndromes: Uint8Array,
 *   reason?: string
 * }}
 */
export function rsDecode(received, ecCount) {
  if (!Number.isInteger(ecCount) || ecCount < 2 || ecCount > 254) {
    return {
      ok: false,
      codewords: null,
      correctedCount: 0,
      errorPositions: [],
      syndromes: new Uint8Array(0),
      reason: 'INVALID_EC_COUNT',
    };
  }
  const n = received ? received.length : 0;
  if (!received || n <= ecCount || n > 255) {
    return {
      ok: false,
      codewords: null,
      correctedCount: 0,
      errorPositions: [],
      syndromes: new Uint8Array(ecCount),
      reason: 'INVALID_LENGTH',
    };
  }

  const copy = new Uint8Array(received);
  const syndromes = rsSyndromes(copy, ecCount);
  if (!rsHasError(syndromes)) {
    return {
      ok: true,
      codewords: copy,
      correctedCount: 0,
      errorPositions: [],
      syndromes,
    };
  }

  const tMax = ecCount >>> 1;

  // 1. Berlekamp-Massey algorithm (ascending power representation for sigma(z))
  let sigma = new Uint8Array([1]);
  let prevSigma = new Uint8Array([1]);
  let L = 0;
  let m = 1;
  let b = 1;

  for (let step = 0; step < ecCount; step++) {
    let d = syndromes[step];
    for (let i = 1; i <= L; i++) {
      const si = sigma[i];
      const syn = syndromes[step - i];
      if (si !== 0 && syn !== 0) {
        d ^= GF_EXP[GF_LOG[si] + GF_LOG[syn]];
      }
    }
    if (d === 0) {
      m++;
    } else {
      const coef = gfDiv(d, b);
      const nextLen = Math.max(sigma.length, prevSigma.length + m);
      const nextSigma = new Uint8Array(nextLen);
      nextSigma.set(sigma);
      for (let i = 0; i < prevSigma.length; i++) {
        if (prevSigma[i] !== 0) {
          nextSigma[i + m] ^= gfMul(coef, prevSigma[i]);
        }
      }
      if (2 * L <= step) {
        prevSigma = sigma;
        sigma = nextSigma;
        L = step + 1 - L;
        b = d;
        m = 1;
      } else {
        sigma = nextSigma;
        m++;
      }
    }
  }

  // Validate locator degree
  let deg = sigma.length - 1;
  while (deg > 0 && sigma[deg] === 0) deg--;
  if (deg === 0 || deg !== L || L > tMax) {
    return {
      ok: false,
      codewords: null,
      correctedCount: 0,
      errorPositions: [],
      syndromes,
      reason: 'UNCORRECTABLE_DEGREE',
    };
  }

  // 2. Chien search: evaluate sigma(X^{-1}) for X = alpha^{n - 1 - idx}
  const errorPositions = [];
  const errorX = [];
  const errorXInv = [];
  for (let idx = 0; idx < n; idx++) {
    const p = n - 1 - idx;
    const xInv = p === 0 ? 1 : GF_EXP[255 - p];
    // Evaluate sigma(xInv) = sum_{i=0..L} sigma[i] * xInv^i
    let val = sigma[0];
    let xPow = 1;
    for (let i = 1; i <= L; i++) {
      xPow = gfMul(xPow, xInv);
      if (sigma[i] !== 0) {
        val ^= gfMul(sigma[i], xPow);
      }
    }
    if (val === 0) {
      errorPositions.push(idx);
      errorX.push(GF_EXP[p]);
      errorXInv.push(xInv);
    }
  }

  if (errorPositions.length !== L) {
    return {
      ok: false,
      codewords: null,
      correctedCount: 0,
      errorPositions: [],
      syndromes,
      reason: 'CHIEN_ROOT_MISMATCH',
    };
  }

  // 3. Error evaluator polynomial Omega(z) = S(z) * sigma(z) mod z^L (degree < L)
  const omega = new Uint8Array(L);
  for (let k = 0; k < L; k++) {
    let acc = 0;
    for (let i = 0; i <= k; i++) {
      const si = sigma[i];
      const syn = syndromes[k - i];
      if (si !== 0 && syn !== 0) {
        acc ^= GF_EXP[GF_LOG[si] + GF_LOG[syn]];
      }
    }
    omega[k] = acc;
  }

  // 4. Forney algorithm (fcr = 0 => Y_m = X_m * Omega(X_m^{-1}) / sigma'(X_m^{-1}))
  for (let e = 0; e < L; e++) {
    const x = errorX[e];
    const xInv = errorXInv[e];

    // Evaluate Omega(xInv)
    let num = 0;
    let xPow = 1;
    for (let i = 0; i < L; i++) {
      if (omega[i] !== 0) {
        num ^= gfMul(omega[i], xPow);
      }
      xPow = gfMul(xPow, xInv);
    }

    // Evaluate formal derivative sigma'(xInv) = sum_{odd i} sigma[i] * xInv^{i-1}
    let den = 0;
    const xInvSq = gfMul(xInv, xInv);
    let evenPow = 1;
    for (let i = 1; i <= L; i += 2) {
      if (sigma[i] !== 0) {
        den ^= gfMul(sigma[i], evenPow);
      }
      evenPow = gfMul(evenPow, xInvSq);
    }

    if (den === 0) {
      return {
        ok: false,
        codewords: null,
        correctedCount: 0,
        errorPositions: [],
        syndromes,
        reason: 'FORNEY_ZERO_DENOMINATOR',
      };
    }

    const mag = gfMul(x, gfDiv(num, den));
    if (mag === 0) {
      return {
        ok: false,
        codewords: null,
        correctedCount: 0,
        errorPositions: [],
        syndromes,
        reason: 'FORNEY_ZERO_MAGNITUDE',
      };
    }
    copy[errorPositions[e]] ^= mag;
  }

  // 5. Post-correction verification: all syndromes must vanish
  const postSyndromes = rsSyndromes(copy, ecCount);
  if (rsHasError(postSyndromes)) {
    return {
      ok: false,
      codewords: null,
      correctedCount: 0,
      errorPositions: [],
      syndromes,
      reason: 'POST_VERIFY_FAILED',
    };
  }

  return {
    ok: true,
    codewords: copy,
    correctedCount: L,
    errorPositions,
    syndromes,
  };
}
