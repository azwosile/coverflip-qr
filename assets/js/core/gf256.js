/**
 * Finite-field arithmetic over GF(256) (primitive polynomial 0x11D: x^8 + x^4 + x^3 + x^2 + 1)
 * and bit-packed Gauss-Jordan RREF linear solver over GF(2) supporting multiple RHS columns.
 * Zero external / DOM dependencies.
 */

export const GF_POLY = 0x11d;
export const GF_EXP = new Uint8Array(512);
export const GF_LOG = new Uint8Array(256);

(function initGfTables() {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) {
      x ^= GF_POLY;
    }
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

export const POPCOUNT_8 = new Uint8Array(256);
(function initPopcount() {
  for (let i = 0; i < 256; i++) {
    POPCOUNT_8[i] = POPCOUNT_8[i >>> 1] + (i & 1);
  }
})();

export function popcount8(byte) {
  return POPCOUNT_8[byte & 0xff];
}

export function gfAdd(a, b) {
  return (a ^ b) & 0xff;
}

export function gfSub(a, b) {
  return (a ^ b) & 0xff;
}

export function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

export function gfDiv(a, b) {
  if (b === 0) {
    throw new RangeError('GF(256) division by zero');
  }
  if (a === 0) return 0;
  return GF_EXP[GF_LOG[a] + 255 - GF_LOG[b]];
}

export function gfInv(a) {
  if (a === 0) {
    throw new RangeError('GF(256) multiplicative inverse of zero');
  }
  return GF_EXP[255 - GF_LOG[a]];
}

export function gfPow(a, power) {
  if (power === 0) return 1;
  if (a === 0) return 0;
  const exp = ((GF_LOG[a] * power) % 255 + 255) % 255;
  return GF_EXP[exp];
}

/**
 * Polynomials over GF(256) use descending power convention:
 * p[0] is the highest-degree coefficient, p[p.length - 1] is the constant term.
 */
export function gfPolyScale(p, scalar) {
  const out = new Uint8Array(p.length);
  if (scalar === 0) return out;
  for (let i = 0; i < p.length; i++) {
    out[i] = gfMul(p[i], scalar);
  }
  return out;
}

export function gfPolyAdd(p, q) {
  const len = Math.max(p.length, q.length);
  const out = new Uint8Array(len);
  const pOff = len - p.length;
  const qOff = len - q.length;
  for (let i = 0; i < p.length; i++) {
    out[i + pOff] ^= p[i];
  }
  for (let i = 0; i < q.length; i++) {
    out[i + qOff] ^= q[i];
  }
  return out;
}

export function gfPolyMul(p, q) {
  if (p.length === 0 || q.length === 0) return new Uint8Array(0);
  const out = new Uint8Array(p.length + q.length - 1);
  for (let i = 0; i < p.length; i++) {
    const pi = p[i];
    if (pi === 0) continue;
    for (let j = 0; j < q.length; j++) {
      const qj = q[j];
      if (qj === 0) continue;
      out[i + j] ^= GF_EXP[GF_LOG[pi] + GF_LOG[qj]];
    }
  }
  return out;
}

export function gfPolyEval(p, x) {
  if (p.length === 0) return 0;
  let acc = p[0];
  for (let i = 1; i < p.length; i++) {
    acc = gfMul(acc, x) ^ p[i];
  }
  return acc;
}

export function gfPolyDivMod(dividend, divisor) {
  let dStart = 0;
  while (dStart < divisor.length && divisor[dStart] === 0) dStart++;
  if (dStart === divisor.length) {
    throw new RangeError('GF(256) polynomial division by zero');
  }
  const div = dStart === 0 ? divisor : divisor.subarray(dStart);
  const rem = new Uint8Array(dividend);
  const leadInv = gfInv(div[0]);
  const qLen = Math.max(0, dividend.length - div.length + 1);
  const quotient = new Uint8Array(qLen);

  for (let i = 0; i < qLen; i++) {
    const coef = gfMul(rem[i], leadInv);
    quotient[i] = coef;
    if (coef !== 0) {
      for (let j = 0; j < div.length; j++) {
        rem[i + j] ^= gfMul(div[j], coef);
      }
    }
  }
  const remainder = rem.slice(qLen);
  return { quotient, remainder };
}

/**
 * Shared Gauss-Jordan RREF solver over GF(2) for A * x = b_k (k = 0..numRhs-1).
 *
 * @param {Array<Uint8Array|Array<number>>} rowsA - numRows x numCols binary matrix (0/1 entries)
 * @param {number} numCols - number of unknowns
 * @param {Array<Uint8Array|Array<number>>} rhsList - array of RHS binary vectors (each length numRows)
 * @returns {{
 *   numRows: number,
 *   numCols: number,
 *   rank: number,
 *   pivotCols: number[],
 *   freeCols: number[],
 *   solvable: boolean[],
 *   particulars: Array<Uint8Array | null>,
 *   nullBasis: Uint8Array[]
 * }}
 */
export function solveF2MultiRhs(rowsA, numCols, rhsList) {
  const numRows = rowsA.length;
  const numRhs = rhsList.length;
  const aWords = (numCols + 31) >>> 5;
  const bWords = Math.max(1, (numRhs + 31) >>> 5);

  const matA = new Uint32Array(numRows * aWords);
  const matB = new Uint32Array(numRows * bWords);

  for (let r = 0; r < numRows; r++) {
    const row = rowsA[r];
    const rowOffA = r * aWords;
    for (let c = 0; c < numCols; c++) {
      if (row[c] & 1) {
        matA[rowOffA + (c >>> 5)] |= 1 << (c & 31);
      }
    }
    const rowOffB = r * bWords;
    for (let k = 0; k < numRhs; k++) {
      if (rhsList[k][r] & 1) {
        matB[rowOffB + (k >>> 5)] |= 1 << (k & 31);
      }
    }
  }

  const pivotCols = [];
  const freeCols = [];
  let rank = 0;

  for (let c = 0; c < numCols; c++) {
    const wIdx = c >>> 5;
    const bitMask = 1 << (c & 31);

    let pivotRow = -1;
    for (let r = rank; r < numRows; r++) {
      if (matA[r * aWords + wIdx] & bitMask) {
        pivotRow = r;
        break;
      }
    }

    if (pivotRow === -1) {
      freeCols.push(c);
      continue;
    }

    if (pivotRow !== rank) {
      const off1 = rank * aWords;
      const off2 = pivotRow * aWords;
      for (let w = 0; w < aWords; w++) {
        const tmp = matA[off1 + w];
        matA[off1 + w] = matA[off2 + w];
        matA[off2 + w] = tmp;
      }
      const bOff1 = rank * bWords;
      const bOff2 = pivotRow * bWords;
      for (let w = 0; w < bWords; w++) {
        const tmp = matB[bOff1 + w];
        matB[bOff1 + w] = matB[bOff2 + w];
        matB[bOff2 + w] = tmp;
      }
    }

    const pivOffA = rank * aWords;
    const pivOffB = rank * bWords;
    for (let r = 0; r < numRows; r++) {
      if (r === rank) continue;
      const rOffA = r * aWords;
      if (matA[rOffA + wIdx] & bitMask) {
        for (let w = wIdx; w < aWords; w++) {
          matA[rOffA + w] ^= matA[pivOffA + w];
        }
        const rOffB = r * bWords;
        for (let w = 0; w < bWords; w++) {
          matB[rOffB + w] ^= matB[pivOffB + w];
        }
      }
    }

    pivotCols.push(c);
    rank++;
  }

  const solvable = new Array(numRhs);
  const particulars = new Array(numRhs);
  for (let k = 0; k < numRhs; k++) {
    const bw = k >>> 5;
    const bBit = 1 << (k & 31);
    let ok = true;
    for (let r = rank; r < numRows; r++) {
      if (matB[r * bWords + bw] & bBit) {
        ok = false;
        break;
      }
    }
    solvable[k] = ok;
    if (!ok) {
      particulars[k] = null;
      continue;
    }
    const x0 = new Uint8Array(numCols);
    for (let r = 0; r < rank; r++) {
      if (matB[r * bWords + bw] & bBit) {
        x0[pivotCols[r]] = 1;
      }
    }
    particulars[k] = x0;
  }

  const nullBasis = new Array(freeCols.length);
  for (let fi = 0; fi < freeCols.length; fi++) {
    const fc = freeCols[fi];
    const fw = fc >>> 5;
    const fBit = 1 << (fc & 31);
    const vec = new Uint8Array(numCols);
    vec[fc] = 1;
    for (let r = 0; r < rank; r++) {
      if (matA[r * aWords + fw] & fBit) {
        vec[pivotCols[r]] = 1;
      }
    }
    nullBasis[fi] = vec;
  }

  return {
    numRows,
    numCols,
    rank,
    pivotCols,
    freeCols,
    solvable,
    particulars,
    nullBasis,
  };
}

/**
 * Convenience wrapper for a single RHS over GF(2).
 */
export function solveF2(rowsA, rhs, numCols = rowsA[0]?.length ?? 0) {
  const res = solveF2MultiRhs(rowsA, numCols, [rhs]);
  return {
    rank: res.rank,
    pivotCols: res.pivotCols,
    freeCols: res.freeCols,
    solvable: res.solvable[0],
    particular: res.particulars[0],
    nullBasis: res.nullBasis,
  };
}
