import test from 'node:test';
import assert from 'node:assert/strict';

import {
  GF_EXP,
  GF_LOG,
  gfAdd,
  gfMul,
  gfDiv,
  gfInv,
  gfPow,
  gfPolyMul,
  gfPolyDivMod,
  gfPolyEval,
  solveF2,
  solveF2MultiRhs,
  popcount8,
  rsGeneratorPoly,
  rsEncode,
  rsSyndromes,
  rsHasError,
  rsDecode,
  FORBIDDEN_MASKS,
  getAllowedMasks,
  isHighRiskFormatMask,
  encodeFormatInfo,
  decodeFormatInfo,
  maskBit,
  getQrLayout,
  encodeByteMode,
  decodeByteMode,
  renderCodewordsToMatrix,
  extractCodewordsFromMatrix,
  computePenaltyBreakdown,
  computePenaltyScore,
  rotateMatrixCW,
  rotateRectCW,
  hammingDistance,
  MODULE_ROLE,
  PROFILES,
  PROFILE_ORDER,
  CoverFlipError,
  recommendProfile,
  computeProfileGeometry,
  inspectUrlPairDiff,
  solveCoverFlip,
  evaluateCoveredState,
  renderQrToCanvas,
  buildQrSvg,
  buildFoldCardSvg,
} from '../assets/js/core/index.js';

// ============================================================================
// 1. GF(256) & F2 Linear Algebra
// ============================================================================

test('GF(256) field axioms and polynomial arithmetic (0x11D)', () => {
  assert.equal(GF_EXP[0], 1);
  assert.equal(GF_EXP[8], 0x1d); // alpha^8 = x^4 + x^3 + x^2 + 1
  assert.equal(GF_EXP[255], 1);

  for (let a = 1; a < 256; a++) {
    assert.equal(GF_EXP[GF_LOG[a]], a);
    assert.equal(gfMul(a, gfInv(a)), 1);
    assert.equal(gfDiv(gfMul(a, 0x57), 0x57), a);
    assert.equal(gfPow(a, 255), 1);
  }
  assert.equal(gfMul(0, 123), 0);
  assert.equal(gfAdd(0xab, 0xab), 0);
  assert.throws(() => gfDiv(1, 0), RangeError);
  assert.throws(() => gfInv(0), RangeError);

  const p = new Uint8Array([0x03, 0x5a, 0x11, 0x99]);
  const q = new Uint8Array([0x01, 0x07, 0x2c]);
  const prod = gfPolyMul(p, q);
  const { quotient, remainder } = gfPolyDivMod(prod, q);
  assert.deepEqual(Array.from(quotient), Array.from(p));
  assert.deepEqual(Array.from(remainder), [0, 0]);
  assert.equal(gfPolyEval(prod, 0x42), gfMul(gfPolyEval(p, 0x42), gfPolyEval(q, 0x42)));
});

test('F2 multi-RHS Gauss-Jordan RREF solver (including > 64 cols multi-word)', () => {
  // Deterministic wide system: 20 rows x 72 cols (3 Uint32 words per row)
  const numRows = 20;
  const numCols = 72;
  let rng = 0x12345678;
  const nextBit = () => {
    rng ^= rng << 13;
    rng ^= rng >>> 17;
    rng ^= rng << 5;
    return (rng >>> 0) & 1;
  };
  const A = Array.from({ length: numRows }, () => {
    const row = new Uint8Array(numCols);
    for (let c = 0; c < numCols; c++) row[c] = nextBit();
    return row;
  });

  // Construct 5 consistent RHS vectors + 1 inconsistent vector if rank < numRows
  const rhsList = [];
  for (let k = 0; k < 5; k++) {
    const xTrue = new Uint8Array(numCols);
    for (let c = 0; c < numCols; c++) xTrue[c] = nextBit();
    const b = new Uint8Array(numRows);
    for (let r = 0; r < numRows; r++) {
      let acc = 0;
      for (let c = 0; c < numCols; c++) acc ^= A[r][c] & xTrue[c];
      b[r] = acc;
    }
    rhsList.push(b);
  }

  const res = solveF2MultiRhs(A, numCols, rhsList);
  assert.equal(res.rank + res.freeCols.length, numCols);
  assert.equal(res.nullBasis.length, res.freeCols.length);

  // Verify every particular solution satisfies A * x0 = b
  for (let k = 0; k < rhsList.length; k++) {
    assert.equal(res.solvable[k], true);
    const x0 = res.particulars[k];
    for (let r = 0; r < numRows; r++) {
      let acc = 0;
      for (let c = 0; c < numCols; c++) acc ^= A[r][c] & x0[c];
      assert.equal(acc, rhsList[k][r]);
    }
  }

  // Verify every nullspace basis vector satisfies A * v = 0
  for (const v of res.nullBasis) {
    for (let r = 0; r < numRows; r++) {
      let acc = 0;
      for (let c = 0; c < numCols; c++) acc ^= A[r][c] & v[c];
      assert.equal(acc, 0);
    }
  }

  // Inconsistent system test
  const badA = [
    new Uint8Array([1, 0, 1]),
    new Uint8Array([0, 1, 1]),
    new Uint8Array([1, 1, 0]),
  ];
  const badB = new Uint8Array([1, 0, 0]); // row0 ^ row1 = row2, but 1 ^ 0 !== 0
  const badRes = solveF2(badA, badB, 3);
  assert.equal(badRes.solvable, false);
  assert.equal(badRes.particular, null);
});

// ============================================================================
// 2. Reed-Solomon Codec (Encode + BM/Chien/Forney Decode)
// ============================================================================

test('RS(n,k) systematic encode, MDS weight, and BM+Chien+Forney decode up to t errors', () => {
  const configs = [
    { k: 44, ec: 26, t: 13 }, // v3-M
    { k: 80, ec: 20, t: 10 }, // v4-L
    { k: 108, ec: 26, t: 13 }, // v5-L
  ];

  let rng = 0xabcdef01;
  const nextU8 = () => {
    rng ^= rng << 13;
    rng ^= rng >>> 17;
    rng ^= rng << 5;
    return (rng >>> 0) & 0xff;
  };

  for (const { k, ec, t } of configs) {
    const gen = rsGeneratorPoly(ec);
    assert.equal(gen.length, ec + 1);
    assert.equal(gen[0], 1);

    const data = new Uint8Array(k);
    for (let i = 0; i < k; i++) data[i] = nextU8();

    const cw = rsEncode(data, ec);
    assert.equal(cw.length, k + ec);
    assert.deepEqual(Array.from(cw.subarray(0, k)), Array.from(data));
    assert.equal(rsHasError(rsSyndromes(cw, ec)), false);

    // MDS property: 1-byte data difference => weight === ec + 1
    const data2 = new Uint8Array(data);
    data2[Math.floor(k / 2)] ^= 0x3c;
    const cw2 = rsEncode(data2, ec);
    assert.equal(hammingDistance(cw, cw2), ec + 1);

    // Error correction for 0, 1, 5, t errors
    for (const numErrs of [0, 1, 5, t]) {
      const corrupted = new Uint8Array(cw);
      const chosen = new Set();
      while (chosen.size < numErrs) {
        chosen.add(nextU8() % (k + ec));
      }
      for (const pos of chosen) {
        let mag = nextU8();
        if (mag === 0) mag = 0x55;
        corrupted[pos] ^= mag;
      }

      const decoded = rsDecode(corrupted, ec);
      assert.equal(decoded.ok, true, `Failed to decode ${numErrs} errors for RS(${k + ec},${k})`);
      assert.equal(decoded.correctedCount, numErrs);
      assert.deepEqual(Array.from(decoded.codewords), Array.from(cw));
    }

    // Beyond t errors (t + 1 errors with well-spread positions) should fail or never silently misdecode as valid original
    const over = new Uint8Array(cw);
    for (let i = 0; i <= t; i++) {
      over[i * 2] ^= 0xa5 ^ (i + 1);
    }
    const overRes = rsDecode(over, ec);
    assert.equal(overRes.ok, false, `Expected t+1=${t + 1} errors to fail hard-decision decoding`);
  }
});

// ============================================================================
// 3. ISO/IEC 18004 Spec, High-Risk Format Blacklist, 7-bit Remainder Mask XOR
// ============================================================================

test('Format Info BCH(15,5) exact vectors and high-risk over-cover mask audit (M:6, L:4,6)', () => {
  // Known ISO/IEC 18004 Table C.1 values
  assert.equal(encodeFormatInfo('M', 0), 0x5412);
  assert.equal(encodeFormatInfo('L', 0), 0x77c4);

  // Exact decoding up to 3 bit flips
  for (const ec of ['L', 'M', 'Q', 'H']) {
    for (let m = 0; m < 8; m++) {
      const bits = encodeFormatInfo(ec, m);
      const dec0 = decodeFormatInfo(bits);
      assert.equal(dec0.ok, true);
      assert.equal(dec0.ecLevel, ec);
      assert.equal(dec0.mask, m);
      assert.equal(dec0.distance, 0);

      // 3-bit flip
      const dec3 = decodeFormatInfo(bits ^ 0b101001000000000);
      assert.equal(dec3.ok, true);
      assert.equal(dec3.ecLevel, ec);
      assert.equal(dec3.mask, m);
      assert.equal(dec3.distance, 3);
    }
  }

  // Empirical audit check (#13): when c=0..5 slips upward to r=8, Copy 1 bits 14..9 (at (8,0..5)) are forced white (0).
  // Clearing top 6 bits (mask 0x01FF keeps bits 8..0):
  const misdecodes = [];
  for (const ec of ['M', 'L']) {
    for (let m = 0; m < 8; m++) {
      const orig = encodeFormatInfo(ec, m);
      const whitenedCopy1 = orig & 0x01ff; // (8, 0..5) = bits 14..9 cleared to 0
      const dec = decodeFormatInfo(whitenedCopy1);
      if (dec.ok && (dec.ecLevel !== ec || dec.mask !== m)) {
        misdecodes.push(`${ec}:${m}->${dec.ecLevel}:${dec.mask}`);
      }
    }
  }
  assert.deepEqual(misdecodes, ['M:6->Q:5', 'L:4->H:7', 'L:6->H:5']);
  assert.equal(isHighRiskFormatMask('M', 6), true);
  assert.equal(isHighRiskFormatMask('L', 4), true);
  assert.equal(isHighRiskFormatMask('L', 6), true);
  assert.deepEqual(getAllowedMasks('M'), [0, 1, 2, 3, 4, 5, 7]);
  assert.deepEqual(getAllowedMasks('L'), [0, 1, 2, 3, 5, 7]);
  assert.deepEqual(Array.from(FORBIDDEN_MASKS.M), [6]);
  assert.deepEqual(Array.from(FORBIDDEN_MASKS.L), [4, 6]);
});

test('7-bit Remainder MUST undergo Mask XOR (§7.8.2) across v3/v4/v5 and all 8 masks', () => {
  for (const profileId of PROFILE_ORDER) {
    const profile = PROFILES[profileId];
    const layout = getQrLayout(profile.version);
    assert.equal(layout.remainderCoords.length, 7);

    const zeroData = new Uint8Array(profile.dataCodewords);
    const cw = rsEncode(zeroData, profile.ecCodewords);

    for (let m = 0; m < 8; m++) {
      const mat = renderCodewordsToMatrix(cw, profile.version, profile.ecLevel, m);
      for (let i = 0; i < 7; i++) {
        const [r, c] = layout.remainderCoords[i];
        assert.equal(
          mat[r * profile.size + c],
          maskBit(m, r, c),
          `Remainder bit ${i} at (${r},${c}) in ${profileId} mask ${m} must equal maskBit`
        );
      }
      // Round-trip extraction
      const extracted = extractCodewordsFromMatrix(mat, profile.version, m);
      assert.deepEqual(Array.from(extracted), Array.from(cw));
    }
  }
});

test('Dynamic geometry derivation & +2 col over-cover immunity invariants for all 3 profiles', () => {
  const g3 = computeProfileGeometry('v3-m-4col');
  assert.equal(g3.collateralDataCount, 0);
  assert.deepEqual(Array.from(g3.triggerCodewords), [65, 66, 67, 68, 69]);
  assert.deepEqual(Array.from(g3.forcedA), [61, 62, 63, 64]);
  assert.equal(g3.crossBorderBits.length, 1);
  assert.deepEqual(g3.crossBorderBits[0], { r: 20, c: 3, cwIdx: 64, bitPos: 0 });
  assert.equal(g3.remainderHitsInCover, 7);

  const g4 = computeProfileGeometry('v4-l-4col');
  assert.equal(g4.collateralDataCount, 0);
  assert.deepEqual(Array.from(g4.triggerCodewords), [93, 94, 95, 96, 97, 98, 99]);
  assert.deepEqual(Array.from(g4.forcedA), [88, 89, 90, 91, 92]);
  assert.equal(g4.crossBorderBits.length, 1);
  assert.deepEqual(g4.crossBorderBits[0], { r: 24, c: 3, cwIdx: 92, bitPos: 0 });
  assert.equal(g4.remainderHitsInCover, 7);

  const g5 = computeProfileGeometry('v5-l-4col');
  assert.equal(g5.collateralDataCount, 0);
  assert.deepEqual(Array.from(g5.triggerCodewords), [127, 128, 129, 130, 131, 132, 133]);
  assert.deepEqual(Array.from(g5.forcedA), [119, 120, 121, 122, 123, 124, 125, 126]);
  assert.equal(g5.crossBorderBits.length, 1);
  assert.deepEqual(g5.crossBorderBits[0], { r: 28, c: 3, cwIdx: 124, bitPos: 0 });
  assert.equal(g5.remainderHitsInCover, 7);
});

test('N1–N4 Penalty Score, 4-way rotation, and Byte mode capacity boundaries', () => {
  // Checkerboard has N1=0, N2=0, N3=0, N4=0 (for even size)
  const size = 12;
  const checker = new Uint8Array(size * size);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      checker[r * size + c] = (r + c) & 1;
    }
  }
  const pb = computePenaltyBreakdown(checker, size);
  assert.equal(pb.n1, 0);
  assert.equal(pb.n2, 0);
  assert.equal(pb.n3, 0);
  assert.equal(pb.n4, 0);
  assert.equal(computePenaltyScore(checker, size), 0);

  // Rotation 90 * 4 === identity
  const mat = new Uint8Array(29 * 29);
  mat[9 * 29 + 2] = 1;
  mat[20 * 29 + 3] = 1;
  let cur = mat;
  for (let i = 0; i < 4; i++) cur = rotateMatrixCW(cur, 29, 90);
  assert.deepEqual(Array.from(cur), Array.from(mat));

  const rect = { r0: 9, r1: 20, c0: 0, c1: 3 };
  assert.deepEqual(rotateRectCW(rect, 29, 90), { r0: 0, r1: 3, c0: 8, c1: 19 });
  assert.deepEqual(rotateRectCW(rect, 29, 180), { r0: 8, r1: 19, c0: 25, c1: 28 });
  assert.deepEqual(rotateRectCW(rect, 29, 270), { r0: 25, r1: 28, c0: 9, c1: 20 });

  // Byte mode exact max capacity round-trip
  for (const id of PROFILE_ORDER) {
    const p = PROFILES[id];
    const maxStr = 'A'.repeat(p.maxPayloadBytes);
    const enc = encodeByteMode(maxStr, p.dataCodewords);
    assert.equal(decodeByteMode(enc, p.dataCodewords), maxStr);
    assert.throws(() => encodeByteMode(maxStr + 'X', p.dataCodewords), RangeError);
  }
});

// ============================================================================
// 4. URL Pair Diff Inspection, 3 Diff Types, Warnings & Error Handling
// ============================================================================

test('recommendProfile & inspectUrlPairDiff: all 3 valid 1-byte diff types and invalid inputs', () => {
  assert.equal(recommendProfile(29), 'v3-m-4col');
  assert.equal(recommendProfile(34), 'v3-m-4col');
  assert.equal(recommendProfile(35), 'v4-l-4col');
  assert.equal(recommendProfile(67), 'v4-l-4col');
  assert.equal(recommendProfile(68), 'v5-l-4col');
  assert.equal(recommendProfile(95), 'v5-l-4col');
  assert.equal(recommendProfile(96), null);

  // Type 1: Same high nibble ('a'=0x61 vs 'b'=0x62)
  const d1 = inspectUrlPairDiff('https://ex.io/a/#', 'https://ex.io/b/#', 'v3-m-4col');
  assert.equal(d1.ok, true);
  assert.equal(d1.diffType, 'same-high-nibble');
  assert.equal(d1.diffDataCodewordCount, 1);

  // Type 2: Same low nibble ('a'=0x61 vs 'A'=0x41)
  const d2 = inspectUrlPairDiff('https://ex.io/a/#', 'https://ex.io/A/#', 'v3-m-4col');
  assert.equal(d2.ok, true);
  assert.equal(d2.diffType, 'same-low-nibble');
  assert.equal(d2.diffDataCodewordCount, 1);

  // Type 3: Adjacent two-char nibble-aligned ('a1' vs 'bA')
  const d3 = inspectUrlPairDiff('https://ex.io/a1/#', 'https://ex.io/bA/#', 'v3-m-4col');
  assert.equal(d3.ok, true);
  assert.equal(d3.diffType, 'adjacent-nibble-pair');
  assert.equal(d3.diffDataCodewordCount, 1);

  // Invalid: Non-ASCII
  const badAscii = inspectUrlPairDiff('https://ex.io/中文/#', 'https://ex.io/英文/#', 'v3-m-4col');
  assert.equal(badAscii.ok, false);
  assert.equal(badAscii.code, 'NON_ASCII');
  assert.match(badAscii.error, /ASCII/);

  // Invalid: Length mismatch
  const badLen = inspectUrlPairDiff('https://ex.io/a/#', 'https://ex.io/ab/#', 'v3-m-4col');
  assert.equal(badLen.ok, false);
  assert.equal(badLen.code, 'LENGTH_MISMATCH');
  assert.match(badLen.error, /等长/);
  assert.ok(badLen.suggestions.length > 0);

  // Invalid: Identical
  const badSame = inspectUrlPairDiff('https://ex.io/a/#', 'https://ex.io/a/#', 'v3-m-4col');
  assert.equal(badSame.ok, false);
  assert.equal(badSame.code, 'IDENTICAL_INPUTS');
  assert.ok(badSame.suggestions.length > 0);

  // Invalid: Multi-byte diff ('a'=0x61 vs 'z'=0x7A differ in BOTH high and low nibbles => 2 codewords!)
  const badMulti = inspectUrlPairDiff('https://ex.io/a/#', 'https://ex.io/z/#', 'v3-m-4col');
  assert.equal(badMulti.ok, false);
  assert.equal(badMulti.code, 'MULTI_BYTE_DIFF');
  assert.equal(badMulti.diffDataCodewordCount, 2);
  assert.ok(badMulti.suggestions.length > 0);
  // Every suggestion must itself pass inspectUrlPairDiff!
  for (const s of badMulti.suggestions) {
    const check = inspectUrlPairDiff(s.prefixA, s.prefixB, 'v3-m-4col');
    assert.equal(check.ok, true);
  }

  // Invalid: Capacity overflow
  const badCap = inspectUrlPairDiff(
    'https://example.com/very-long-path-a/#',
    'https://example.com/very-long-path-b/#',
    'v3-m-4col'
  );
  assert.equal(badCap.ok, false);
  assert.equal(badCap.code, 'CAPACITY_EXCEEDED');
  assert.equal(badCap.recommendedProfileId, 'v4-l-4col');

  // solveCoverFlip must throw CoverFlipError cleanly, never produce broken output
  assert.throws(
    () => solveCoverFlip({ prefixA: 'https://ex.io/a/#', prefixB: 'https://ex.io/z/#', profileId: 'v3-m-4col' }),
    (err) => err instanceof CoverFlipError && err.code === 'MULTI_BYTE_DIFF'
  );
  assert.throws(
    () => solveCoverFlip({ prefixA: '测试A', prefixB: '测试B', profileId: 'v3-m-4col' }),
    (err) => err instanceof CoverFlipError && err.code === 'NON_ASCII'
  );
});

test('LOW_TRIGGER_WEIGHT warning accurately fires when min_{j in T} popcount(Delta[j]) <= 1', () => {
  // Search deterministic single-char high-nibble diffs in v3-m-4col to locate both a low-weight (<=1) and healthy (>=2) pair
  let lowPair = null;
  let healthyPair = null;
  for (let len = 16; len <= 34 && (!lowPair || !healthyPair); len++) {
    const base = 'https://a.co/' + 'x'.repeat(len - 16) + 'a/#';
    for (const ch of 'bcdefghijklmno') {
      const b = base.slice(0, -3) + ch + '/#';
      const info = inspectUrlPairDiff(base, b, 'v3-m-4col');
      if (!info.ok) continue;
      if (info.minTriggerWeight <= 1 && !lowPair) lowPair = [base, b];
      if (info.minTriggerWeight >= 3 && !healthyPair) healthyPair = [base, b];
    }
  }
  assert.ok(lowPair, 'Should find at least one LOW_TRIGGER_WEIGHT pair');
  assert.ok(healthyPair, 'Should find at least one healthy high-weight pair');

  const solLow = solveCoverFlip({ prefixA: lowPair[0], prefixB: lowPair[1], profileId: 'v3-m-4col' });
  assert.ok(solLow.metrics.minTriggerWeight <= 1);
  assert.ok(solLow.warnings.some((w) => w.code === 'LOW_TRIGGER_WEIGHT'));

  const solGood = solveCoverFlip({ prefixA: healthyPair[0], prefixB: healthyPair[1], profileId: 'v3-m-4col' });
  assert.ok(solGood.metrics.minTriggerWeight >= 3);
  assert.equal(solGood.warnings.some((w) => w.code === 'LOW_TRIGGER_WEIGHT'), false);
});

// ============================================================================
// 5. Full-Offset Full-Rank Sweep, Large nullDim (>12), forceCrossBorderDark
// ============================================================================

test('Full-offset sweep across v3-M, v4-L, v5-L: 100% full rank & valid [A-Za-z_] anchors', () => {
  const cases = [
    { profileId: 'v3-m-4col', minP: 4, maxP: 34, L: 8 },
    { profileId: 'v4-l-4col', minP: 4, maxP: 67, L: 11 },
    { profileId: 'v5-l-4col', minP: 4, maxP: 95, L: 11 },
  ];

  for (const { profileId, minP, maxP, L } of cases) {
    const profile = PROFILES[profileId];
    for (let p = minP; p <= maxP; p++) {
      const pad = 'x'.repeat(p - 3);
      const prefixA = `${pad}a/#`;
      const prefixB = `${pad}b/#`;
      const sol = solveCoverFlip({ prefixA, prefixB, profileId, anchorLen: L });
      assert.equal(sol.anchor.length, L);
      assert.match(sol.anchor, /^[A-Za-z_]+$/);
      assert.equal(sol.metrics.rank, profile.split.r * 8, `Expected full rank at ${profileId} P=${p}`);
      assert.equal(isHighRiskFormatMask(profile.ecLevel, sol.mask), false);
    }
  }
});

test('Large anchorLen (nullDim > 12) solves reliably without Gray-code stall', () => {
  const largeCases = [
    { profileId: 'v3-m-4col', prefixA: 'https://q.io/a/#', prefixB: 'https://q.io/b/#', anchorLen: 11 },
    { profileId: 'v3-m-4col', prefixA: 'https://q.io/a/#', prefixB: 'https://q.io/b/#', anchorLen: 20 },
    { profileId: 'v4-l-4col', prefixA: 'https://q.io/a/#', prefixB: 'https://q.io/b/#', anchorLen: 16 },
    { profileId: 'v4-l-4col', prefixA: 'https://q.io/a/#', prefixB: 'https://q.io/b/#', anchorLen: 32 },
    { profileId: 'v5-l-4col', prefixA: 'https://q.io/a/#', prefixB: 'https://q.io/b/#', anchorLen: 24 },
    { profileId: 'v5-l-4col', prefixA: 'https://q.io/a/#', prefixB: 'https://q.io/b/#', anchorLen: 45 },
  ];

  for (const c of largeCases) {
    const sol = solveCoverFlip(c);
    assert.ok(sol.metrics.nullDim > 12, `Expected nullDim > 12, got ${sol.metrics.nullDim}`);
    assert.equal(sol.anchor.length, c.anchorLen);
    assert.match(sol.anchor, /^[A-Za-z_]+$/);
    assert.equal(evaluateCoveredState(sol, 0).state, 'A');
    assert.equal(evaluateCoveredState(sol, 4).state, 'B');
    assert.equal(evaluateCoveredState(sol, 6).state, 'B');
  }
});

test('forceCrossBorderDark guarantees cross-border pixel === 1 and d(W\', C1) >= b + r + 1', () => {
  const samples = [
    { profileId: 'v3-m-4col', prefixA: 'http://192.168.1.100:8080/a/#', prefixB: 'http://192.168.1.100:8080/b/#' },
    { profileId: 'v4-l-4col', prefixA: 'https://azwosile.github.io/coverflip-qr/a/#', prefixB: 'https://azwosile.github.io/coverflip-qr/b/#' },
    { profileId: 'v5-l-4col', prefixA: 'https://azwosile.github.io/coverflip-qr/demo/long/route/v5/channel-a/#', prefixB: 'https://azwosile.github.io/coverflip-qr/demo/long/route/v5/channel-b/#' },
  ];

  for (const s of samples) {
    const sol = solveCoverFlip({ ...s, forceCrossBorderDark: true });
    const geom = computeProfileGeometry(s.profileId);
    for (const cb of geom.crossBorderBits) {
      assert.equal(sol.matrixWCanonical[cb.r * sol.size + cb.c], 1);
    }
    assert.equal(sol.metrics.crossBorderDarkSatisfied, true);
    assert.ok(sol.metrics.dW1_C1 >= sol.profile.split.b + sol.profile.split.r + 1);
  }
});

// ============================================================================
// 6. End-to-End CoverFlip Solver, All 4 Rotations, evaluateCoveredState(0..7), Speed
// ============================================================================

test('End-to-end solver + evaluateCoveredState(0..7) across all 3 profiles, 4 rotations, 3 diff types', () => {
  const scenarios = [
    {
      name: 'v3-m-4col LAN (same-high-nibble)',
      profileId: 'v3-m-4col',
      prefixA: 'http://192.168.1.100:8080/a/#',
      prefixB: 'http://192.168.1.100:8080/b/#',
    },
    {
      name: 'v3-m-4col offline text (same-high-nibble)',
      profileId: 'v3-m-4col',
      prefixA: 'COVERFLIP-QR | STATE: A | #',
      prefixB: 'COVERFLIP-QR | STATE: B | #',
    },
    {
      name: 'v3-m-4col same-low-nibble (a vs A)',
      profileId: 'v3-m-4col',
      prefixA: 'https://demo.dev/mode/a/#',
      prefixB: 'https://demo.dev/mode/A/#',
    },
    {
      name: 'v3-m-4col adjacent-nibble-pair (a1 vs bA)',
      profileId: 'v3-m-4col',
      prefixA: 'https://demo.dev/a1/#',
      prefixB: 'https://demo.dev/bA/#',
    },
    {
      name: 'v4-l-4col GitHub Pages default',
      profileId: 'v4-l-4col',
      prefixA: 'https://azwosile.github.io/coverflip-qr/a/#',
      prefixB: 'https://azwosile.github.io/coverflip-qr/b/#',
    },
    {
      name: 'v5-l-4col long URL',
      profileId: 'v5-l-4col',
      prefixA: 'https://azwosile.github.io/coverflip-qr/experiment/2026/reed-solomon/state-a/#',
      prefixB: 'https://azwosile.github.io/coverflip-qr/experiment/2026/reed-solomon/state-b/#',
    },
  ];

  for (const sc of scenarios) {
    for (const rotation of [0, 90, 180, 270]) {
      const sol = solveCoverFlip({
        prefixA: sc.prefixA,
        prefixB: sc.prefixB,
        profileId: sc.profileId,
        rotation,
      });

      // Closed codeword partition count check
      const cc = sol.codewordCounts;
      assert.equal(cc.shared + cc.groupA + cc.groupB + cc.trigger, cc.total);
      assert.equal(cc.total, sol.profile.totalCodewords);
      assert.equal(sol.moduleRoles.length, sol.size * sol.size);

      // Mask must never be high-risk (M:6, L:4,6)
      assert.equal(isHighRiskFormatMask(sol.ecLevel, sol.mask), false);

      // Penalty optimality check among solved mask candidates
      const solvedCands = sol.maskCandidates.filter((c) => c.anchor !== null);
      assert.ok(solvedCands.length >= 1);
      const minCombined = Math.min(...solvedCands.map((c) => c.combinedPenalty));
      assert.equal(sol.combinedPenalty, minCombined);

      // evaluateCoveredState across coverCols = 0..7
      const s0 = evaluateCoveredState(sol, 0);
      assert.equal(s0.state, 'A');
      assert.equal(s0.rsOk, true);
      assert.equal(s0.decodedText, sol.urlA);
      assert.equal(s0.dA, sol.profile.split.b);
      assert.equal(s0.coverBoxRotated, null);

      // Transition band coverCols = 1..3: must strictly match true RS Hamming sphere (dA <= t -> A, dB <= t -> B, else DEAD_ZONE)
      let sawDeadZone = false;
      for (const cMid of [1, 2, 3]) {
        const sMid = evaluateCoveredState(sol, cMid);
        if (sMid.dA <= sol.profile.t) {
          assert.equal(sMid.state, 'A');
          assert.equal(sMid.rsOk, true);
          assert.equal(sMid.decodedText, sol.urlA);
        } else if (sMid.dB <= sol.profile.t) {
          assert.equal(sMid.state, 'B');
          assert.equal(sMid.rsOk, true);
          assert.equal(sMid.decodedText, sol.urlB);
        } else {
          assert.equal(sMid.state, 'DEAD_ZONE');
          assert.equal(sMid.rsOk, false);
          assert.equal(sMid.decodedText, null);
          sawDeadZone = true;
        }
      }
      assert.equal(sawDeadZone, true, `${sc.name} rot=${rotation} should pass through DEAD_ZONE during coverCols=1..3`);

      for (const cB of [4, 5, 6]) {
        const sB = evaluateCoveredState(sol, cB);
        assert.equal(sB.state, 'B', `${sc.name} rot=${rotation} coverCols=${cB} must decode B`);
        assert.equal(sB.rsOk, true);
        assert.equal(sB.decodedText, sol.urlB);
        assert.ok(sB.dB <= sol.profile.split.a);
        assert.ok(sB.dA >= sol.profile.split.b + sol.profile.split.r);
      }

      const s7 = evaluateCoveredState(sol, 7);
      assert.equal(s7.state, 'TIMING_COLLISION');
      assert.equal(s7.rsOk, false);
      assert.equal(s7.decodedText, null);
    }
  }
});

test('Warm solve performance stays well below 10 ms across all 3 profiles', () => {
  const jobs = [
    { profileId: 'v3-m-4col', prefixA: 'http://192.168.1.100:8080/a/#', prefixB: 'http://192.168.1.100:8080/b/#' },
    { profileId: 'v4-l-4col', prefixA: 'https://azwosile.github.io/coverflip-qr/a/#', prefixB: 'https://azwosile.github.io/coverflip-qr/b/#' },
    { profileId: 'v5-l-4col', prefixA: 'https://azwosile.github.io/coverflip-qr/experiment/2026/reed-solomon/state-a/#', prefixB: 'https://azwosile.github.io/coverflip-qr/experiment/2026/reed-solomon/state-b/#' },
  ];

  // Warmup
  for (const j of jobs) solveCoverFlip(j);

  for (const j of jobs) {
    const runs = 20;
    let totalMs = 0;
    for (let i = 0; i < runs; i++) {
      totalMs += solveCoverFlip(j).solveMs;
    }
    const avgMs = totalMs / runs;
    assert.ok(avgMs < 10, `${j.profileId} average solve time ${avgMs.toFixed(2)} ms exceeded 10 ms`);
  }
});

// ============================================================================
// 7. Canvas Optical Invariant, SVG, and A4 Fold-Tab Print Card Renderer
// ============================================================================

function createMockCanvas(width = 0, height = 0) {
  const ops = [];
  const ctx = {
    imageSmoothingEnabled: true,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    save() { ops.push({ type: 'save' }); },
    restore() { ops.push({ type: 'restore' }); },
    setLineDash(d) { ops.push({ type: 'dash', d }); },
    fillRect(x, y, w, h) {
      ops.push({ type: 'fillRect', fillStyle: this.fillStyle, x, y, w, h });
    },
    strokeRect(x, y, w, h) {
      ops.push({ type: 'strokeRect', strokeStyle: this.strokeStyle, x, y, w, h });
    },
  };
  return {
    width,
    height,
    getContext(kind) {
      assert.equal(kind, '2d');
      return ctx;
    },
    _ctx: ctx,
    _ops: ops,
  };
}

test('renderQrToCanvas enforces strict integer #FFFFFF/#000000 optical invariant in scan mode', () => {
  const sol = solveCoverFlip({
    prefixA: 'https://azwosile.github.io/coverflip-qr/a/#',
    prefixB: 'https://azwosile.github.io/coverflip-qr/b/#',
    profileId: 'v4-l-4col',
  });

  for (const coverCols of [0, 4, 6]) {
    const canvas = createMockCanvas();
    const layoutInfo = renderQrToCanvas(canvas, sol, { coverCols, modulePx: 8, quietZone: 4 });
    assert.equal(canvas._ctx.imageSmoothingEnabled, false);
    assert.equal(layoutInfo.cellPx, 8);
    assert.equal(canvas.width, (sol.size + 8) * 8);
    assert.equal(canvas.height, (sol.size + 8) * 8);

    // Every single draw op in clean scan mode MUST be fillRect with strictly #FFFFFF or #000000 and integer coords
    assert.ok(canvas._ops.length > 10);
    for (const op of canvas._ops) {
      assert.equal(op.type, 'fillRect');
      assert.ok(op.fillStyle === '#FFFFFF' || op.fillStyle === '#000000', `Forbidden color ${op.fillStyle}`);
      assert.ok(Number.isInteger(op.x) && Number.isInteger(op.y) && Number.isInteger(op.w) && Number.isInteger(op.h));
    }
  }

  // X-Ray + highlight + guides mode exercises overlay without mutating solution
  const snapW = new Uint8Array(sol.matrixW);
  const xrayCanvas = createMockCanvas(440, 440);
  renderQrToCanvas(xrayCanvas, sol, {
    coverCols: 4,
    showXray: true,
    xrayOpacity: 0.5,
    highlightRole: 'trigger',
    showCoverGuide: true,
    showOverCoverZone: true,
  });
  assert.ok(xrayCanvas._ops.some((op) => op.type === 'fillRect' && op.fillStyle.startsWith('rgba(')));
  assert.ok(xrayCanvas._ops.some((op) => op.type === 'strokeRect'));
  assert.deepEqual(Array.from(sol.matrixW), Array.from(snapW));
});

test('buildQrSvg & buildFoldCardSvg produce clean, escaped, millimeter-accurate SVGs', () => {
  const sol = solveCoverFlip({
    prefixA: 'https://example.com/q?x=1&t=a#',
    prefixB: 'https://example.com/q?x=1&t=b#',
    profileId: 'v3-m-4col',
  });

  // Clean scan SVG contains only #FFFFFF and #000000
  const svgClean = buildQrSvg(sol, { coverCols: 0, moduleSize: 10 });
  assert.ok(svgClean.startsWith('<svg '));
  assert.ok(svgClean.includes('shape-rendering="crispEdges"'));
  assert.ok(svgClean.includes('fill="#FFFFFF"'));
  assert.ok(svgClean.includes('fill="#000000"'));
  assert.equal(svgClean.includes('data-layer="xray"'), false);

  const svgXray = buildQrSvg(sol, { coverCols: 4, showXray: true, showCoverGuide: true, showOverCoverZone: true });
  assert.ok(svgXray.includes('data-layer="xray"'));
  assert.ok(svgXray.includes('data-layer="cover-guide"'));
  assert.ok(svgXray.includes('data-layer="over-cover-zone"'));

  // A4 Fold Card SVG: exact 210mm x 297mm, clamped qrSizeMm (80..100), XML-escaped URLs & subtitle
  const fold90 = buildFoldCardSvg(sol, { qrSizeMm: 90, title: 'Lab <A&B>', subtitle: 'Spec #1 & Copy' });
  assert.ok(fold90.includes('width="210mm" height="297mm" viewBox="0 0 210 297"'));
  assert.ok(fold90.includes('data-layer="cut-outline"'));
  assert.ok(fold90.includes('data-layer="fold-crease"'));
  assert.ok(fold90.includes('data-layer="outer-alignment-ticks"'));
  assert.ok(fold90.includes('Lab &lt;A&amp;B&gt;'));
  assert.ok(fold90.includes('Spec #1 &amp; Copy'));
  assert.ok(fold90.includes('x=1&amp;t=a#'), 'Must XML-escape ampersand in URL');
  assert.equal(fold90.includes('x=1&t=a#'), false, 'Must not contain raw unescaped ampersand');

  // Out-of-range qrSizeMm clamps to 80 and 100
  const foldSmall = buildFoldCardSvg(sol, { qrSizeMm: 50 });
  assert.ok(foldSmall.includes('码径 80 mm'));
  const foldLarge = buildFoldCardSvg(sol, { qrSizeMm: 140 });
  assert.ok(foldLarge.includes('码径 100 mm'));
});

// ============================================================================
// 8. Audit Remediation Regressions (#28 Items 1–6)
// ============================================================================

test('Audit #1 & #2: A4 fold-tab clears r=8 Format Info Copy 1 (>=0.5*modMm) and keeps fold labels strictly left of hingeX-1.5', () => {
  const samples = [
    { profileId: 'v3-m-4col', prefixA: 'http://192.168.1.100:8080/a/#', prefixB: 'http://192.168.1.100:8080/b/#' },
    { profileId: 'v4-l-4col', prefixA: 'https://azwosile.github.io/coverflip-qr/a/#', prefixB: 'https://azwosile.github.io/coverflip-qr/b/#' },
    { profileId: 'v5-l-4col', prefixA: 'https://azwosile.github.io/coverflip-qr/experiment/2026/reed-solomon/state-a/#', prefixB: 'https://azwosile.github.io/coverflip-qr/experiment/2026/reed-solomon/state-b/#' },
  ];

  for (const s of samples) {
    const sol = solveCoverFlip(s);
    const { r0, r1 } = sol.coverRectCanonical;
    for (const qrSizeMm of [80, 90, 100]) {
      const svg = buildFoldCardSvg(sol, { qrSizeMm });
      const modMm = qrSizeMm / sol.size;
      const qrY = 48;

      const creaseMatch = svg.match(
        /<line data-layer="fold-crease"[^>]*x1="([^"]+)" y1="([^"]+)" x2="([^"]+)" y2="([^"]+)"/
      );
      assert.ok(creaseMatch, `Missing fold-crease for ${s.profileId} ${qrSizeMm}mm`);
      const hingeX = Number(creaseMatch[1]);
      const tabTopY = Number(creaseMatch[2]);
      const tabBotY = Number(creaseMatch[4]);

      // #1: tabTopY === qrY + r0 * modMm => clearance from r=8 center (qrY + 8.5 * modMm) >= 0.5 * modMm
      const r8CenterY = qrY + 8.5 * modMm;
      assert.ok(
        Math.abs(tabTopY - (qrY + r0 * modMm)) <= 0.002,
        `${s.profileId} ${qrSizeMm}mm tabTopY=${tabTopY} expected ${qrY + r0 * modMm}`
      );
      assert.ok(
        tabTopY - r8CenterY >= 0.5 * modMm - 0.002,
        `${s.profileId} ${qrSizeMm}mm must clear r=8 center by >= 0.5*modMm`
      );
      // Still completely covers r0..r1 while staying clear of bottom finder (r = size - 7)
      assert.ok(tabBotY >= qrY + (r1 + 1) * modMm - 0.002);
      assert.ok(tabBotY < qrY + (sol.size - 7) * modMm - 0.5 * modMm);

      // #2: fold-instructions rendered after quiet-zone, right-aligned strictly left of hingeX - 1.5, outside flap band
      const qzIdx = svg.indexOf('data-layer="quiet-zone"');
      const foldInstrIdx = svg.indexOf('data-layer="fold-instructions"');
      assert.ok(qzIdx >= 0 && foldInstrIdx > qzIdx);

      const groupMatch = svg.match(/<g data-layer="fold-instructions">([\s\S]*?)<\/g>/);
      assert.ok(groupMatch, 'Missing fold-instructions group');
      const textMatches = Array.from(
        groupMatch[1].matchAll(/<text\s+x="([^"]+)"\s+y="([^"]+)"\s+text-anchor="([^"]+)"/g)
      );
      assert.equal(textMatches.length, 4);
      for (const m of textMatches) {
        const tx = Number(m[1]);
        const ty = Number(m[2]);
        assert.equal(m[3], 'end');
        assert.ok(tx <= hingeX - 1.5, `Fold instruction x=${tx} must be <= hingeX-1.5 (${hingeX - 1.5})`);
        assert.ok(ty < tabTopY - 1 || ty > tabBotY + 1, `Fold instruction y=${ty} must stay outside flap interior`);
      }
    }
  }
});

test('Audit #3: v5-l-4col 105B/106B long URLs wrap into two tspan lines inside A4 footer box', () => {
  const longCases = [
    {
      name: '105B',
      prefixA: 'https://azwosile.github.io/coverflip-qr/experiment/2026/reed-solomon/max-capacity-105-path/a/#',
      prefixB: 'https://azwosile.github.io/coverflip-qr/experiment/2026/reed-solomon/max-capacity-105-path/b/#',
    },
    {
      name: '106B',
      prefixA: 'https://azwosile.github.io/coverflip-qr/experiment/2026/reed-solomon/max-capacity-106-route/a/#',
      prefixB: 'https://azwosile.github.io/coverflip-qr/experiment/2026/reed-solomon/max-capacity-106-route/b/#',
    },
  ];

  for (const c of longCases) {
    const sol = solveCoverFlip({ prefixA: c.prefixA, prefixB: c.prefixB, profileId: 'v5-l-4col' });
    assert.ok(sol.urlA.length >= 105);
    const svg = buildFoldCardSvg(sol, { qrSizeMm: 90 });

    const footerMatch = svg.match(/<g data-layer="card-footer">([\s\S]*?)<\/g>/);
    assert.ok(footerMatch);
    const tspanMatches = Array.from(footerMatch[1].matchAll(/<tspan[^>]*>([^<]*)<\/tspan>/g));
    assert.equal(tspanMatches.length, 4, `${c.name} must wrap URL A and URL B into 2 tspans each`);

    const joinedA = tspanMatches[0][1] + tspanMatches[1][1];
    const joinedB = tspanMatches[2][1] + tspanMatches[3][1];
    assert.equal(joinedA, `[通道 A · 展开] ${sol.urlA}`);
    assert.equal(joinedB, `[通道 B · 合盖] ${sol.urlB}`);
    // Ensure each wrapped half stays well under single-line width budget
    assert.ok(tspanMatches[0][1].length <= 72);
    assert.ok(tspanMatches[1][1].length <= 56);
  }

  // Short URL stays single-line without tspan wrapping
  const shortSol = solveCoverFlip({
    prefixA: 'http://192.168.1.100:8080/a/#',
    prefixB: 'http://192.168.1.100:8080/b/#',
    profileId: 'v3-m-4col',
  });
  const shortSvg = buildFoldCardSvg(shortSol, { qrSizeMm: 90 });
  assert.equal(shortSvg.includes('<tspan'), false);
});

test('Audit #4: renderQrToCanvas / buildQrSvg / buildFoldCardSvg guard NaN/non-finite inputs and strip XML 1.0 control chars', () => {
  const sol = solveCoverFlip({
    prefixA: 'https://example.com/q?x=1&t=a#',
    prefixB: 'https://example.com/q?x=1&t=b#',
    profileId: 'v3-m-4col',
  });

  // renderQrToCanvas NaN / Infinity / null fallbacks
  const c1 = createMockCanvas();
  const info1 = renderQrToCanvas(c1, sol, {
    quietZone: NaN,
    modulePx: NaN,
    targetPx: Infinity,
    xrayOpacity: NaN,
    showXray: true,
  });
  assert.equal(info1.quietZone, 4);
  assert.ok(Number.isInteger(info1.cellPx) && info1.cellPx >= 1);
  assert.ok(Number.isInteger(info1.canvasWidth) && info1.canvasWidth > 0);
  assert.ok(Number.isInteger(info1.canvasHeight) && info1.canvasHeight > 0);
  for (const op of c1._ops) {
    if (op.type === 'fillRect') {
      assert.ok(
        Number.isFinite(op.x) && Number.isFinite(op.y) && Number.isFinite(op.w) && Number.isFinite(op.h)
      );
      assert.equal(String(op.fillStyle).includes('NaN'), false);
    }
  }

  // quietZone: 0 remains valid 0
  const c0 = createMockCanvas();
  const info0 = renderQrToCanvas(c0, sol, { quietZone: 0, modulePx: 5 });
  assert.equal(info0.quietZone, 0);
  assert.equal(info0.canvasWidth, sol.size * 5);

  // buildQrSvg NaN / Infinity / null fallbacks & XML 1.0 illegal control char filtering
  const ctrlPayload = 'Title\x00\x01\x07\x08\x0B\x0C\x0E\x1F\t\n<script>&"\'';
  const svgNan = buildQrSvg(sol, {
    quietZone: NaN,
    moduleSize: NaN,
    xrayOpacity: Infinity,
    showXray: true,
    title: ctrlPayload,
  });
  assert.equal(svgNan.includes('NaN'), false);
  assert.equal(svgNan.includes('Infinity'), false);
  const expectedDim = (sol.size + 8) * 10;
  assert.ok(svgNan.includes(`viewBox="0 0 ${expectedDim} ${expectedDim}"`));
  assert.equal(/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(svgNan), false);
  assert.ok(svgNan.includes('Title\t\n&lt;script&gt;&amp;&quot;&apos;'));

  const svgZeroQz = buildQrSvg(sol, { quietZone: 0, moduleSize: 1 });
  assert.ok(svgZeroQz.includes(`viewBox="0 0 ${sol.size} ${sol.size}"`));

  // buildFoldCardSvg NaN / null qrSizeMm fallback + XML 1.0 control char filtering
  const foldNan = buildFoldCardSvg(sol, { qrSizeMm: NaN, title: ctrlPayload, subtitle: ctrlPayload });
  assert.ok(foldNan.includes('码径 90 mm'));
  assert.equal(/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(foldNan), false);
  assert.ok(foldNan.includes('&lt;script&gt;&amp;&quot;&apos;'));

  const foldNull = buildFoldCardSvg(sol, { qrSizeMm: null });
  assert.ok(foldNull.includes('码径 90 mm'));
});

test('Audit #5: solveCoverFlip and evaluateCoveredState strictly reject null/boolean/empty/non-number rotation, coverCols & anchorLen', () => {
  const base = {
    prefixA: 'http://192.168.1.100:8080/a/#',
    prefixB: 'http://192.168.1.100:8080/b/#',
    profileId: 'v3-m-4col',
  };

  for (const badRot of [null, false, true, '', '0', '90', NaN, Infinity, -Infinity, {}, [], 45]) {
    assert.throws(
      () => solveCoverFlip({ ...base, rotation: badRot }),
      (err) => err instanceof CoverFlipError && err.code === 'INVALID_ROTATION',
      `Expected INVALID_ROTATION for rotation=${JSON.stringify(badRot)}`
    );
  }

  for (const badAnchor of [false, true, '', '8', NaN, Infinity, 7.5]) {
    assert.throws(
      () => solveCoverFlip({ ...base, anchorLen: badAnchor }),
      (err) => err instanceof CoverFlipError && err.code === 'ANCHOR_TOO_SHORT',
      `Expected ANCHOR_TOO_SHORT for anchorLen=${JSON.stringify(badAnchor)}`
    );
  }

  // Omitted / undefined defaults still work
  const sol = solveCoverFlip(base);
  assert.equal(sol.rotation, 0);
  assert.equal(evaluateCoveredState(sol).coverCols, 0);
  assert.equal(evaluateCoveredState(sol, undefined).coverCols, 0);

  for (const badCols of [null, false, true, '', '0', '4', NaN, Infinity, -Infinity, 1.5, -1, 8, {}, []]) {
    assert.throws(
      () => evaluateCoveredState(sol, badCols),
      (err) => err instanceof CoverFlipError && err.code === 'INVALID_COVER_COLS',
      `Expected INVALID_COVER_COLS for coverCols=${JSON.stringify(badCols)}`
    );
  }
});

test('Audit #6: rsEncode enforces data.length + ecCount <= 255 and rsDecode rejects ecCount < 2 or invalid ecCount', () => {
  // Exact boundary 229 + 26 = 255 succeeds
  const maxData = new Uint8Array(229);
  for (let i = 0; i < maxData.length; i++) maxData[i] = (i * 17 + 3) & 0xff;
  const maxCw = rsEncode(maxData, 26);
  assert.equal(maxCw.length, 255);
  assert.equal(rsHasError(rsSyndromes(maxCw, 26)), false);

  // 230 + 26 = 256 > 255 throws RangeError
  assert.throws(() => rsEncode(new Uint8Array(230), 26), RangeError);
  assert.throws(() => rsEncode(new Uint8Array(255), 1), RangeError);

  // rsDecode must reject ecCount < 2 (especially 0 which previously returned ok: true) and non-integer/out-of-range values
  const sampleCw = rsEncode(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), 4);
  for (const badEc of [0, 1, -1, -4, NaN, Infinity, 2.5, 255, null, '4']) {
    const res = rsDecode(sampleCw, badEc);
    assert.equal(res.ok, false, `Expected rsDecode to reject ecCount=${String(badEc)}`);
    assert.equal(res.codewords, null);
    assert.equal(res.reason, 'INVALID_EC_COUNT');
  }
});

// ============================================================================
// 9. Remediation Wave 2 Regressions (SVG Scope Isolation & Print Layout)
// ============================================================================

test('Wave 2 #1: buildFoldCardSvg strictly scopes inline <style> with svg[data-card="a4-fold"] .cf-a4-*', () => {
  const sol = solveCoverFlip({
    prefixA: 'https://azwosile.github.io/coverflip-qr/a/#',
    prefixB: 'https://azwosile.github.io/coverflip-qr/b/#',
    profileId: 'v4-l-4col',
  });
  const svg = buildFoldCardSvg(sol, {
    qrSizeMm: 90,
    title: 'CoverFlip-QR 双态光学卡片',
    subtitle: '沿虚线合上左侧纯白折耳，再举起手机扫同一张码',
  });

  // Root <svg> carries explicit data-card scope attribute
  assert.match(svg, /^<svg\b[^>]*\bdata-card="a4-fold"/);

  // Extract inline <style> block and validate every CSS rule selector
  const styleMatch = svg.match(/<style>([\s\S]*?)<\/style>/);
  assert.ok(styleMatch, 'Expected inline <style> block in buildFoldCardSvg');
  const styleCss = styleMatch[1];

  // Must NEVER contain unscoped/unprefixed global selectors (.mono, .title, .sub, .label, etc.)
  for (const forbidden of [
    '.mono',
    '.title',
    '.sub',
    '.label',
    '.fold-note',
    '.tick-lbl',
    '.warn-lbl',
    '.cut',
    '.fold',
    '.tick',
    '.tick-warn',
  ]) {
    const re = new RegExp(`(?<![A-Za-z0-9_-])${forbidden.replace('.', '\\.')}(?![A-Za-z0-9_-])`);
    assert.equal(
      re.test(styleCss),
      false,
      `Forbidden unprefixed selector ${forbidden} leaked into buildFoldCardSvg <style>`
    );
  }

  // Every CSS rule block in <style> must be scoped under svg[data-card="a4-fold"] .cf-a4-*
  const rules = styleCss
    .split('}')
    .map((chunk) => chunk.trim())
    .filter(Boolean);
  assert.ok(rules.length >= 10, `Expected >= 10 scoped CSS rules, got ${rules.length}`);
  for (const rule of rules) {
    const selectorPart = rule.split('{')[0].trim();
    const selectors = selectorPart.split(',').map((s) => s.trim());
    for (const sel of selectors) {
      assert.match(
        sel,
        /^svg\[data-card="a4-fold"\]\s+\.cf-a4-[a-z0-9-]+$/,
        `Unscoped or unprefixed CSS selector found in <style>: ${sel}`
      );
    }
  }

  // Every class="..." attribute in the SVG markup must use cf-a4-* tokens exclusively
  const classAttrs = Array.from(svg.matchAll(/\bclass="([^"]+)"/g));
  assert.ok(classAttrs.length > 0);
  for (const m of classAttrs) {
    for (const token of m[1].trim().split(/\s+/)) {
      assert.match(token, /^cf-a4-[a-z0-9-]+$/, `Unprefixed class token found in SVG markup: ${token}`);
    }
  }
});

test('Wave 2 #2 & #3: Right safe-band labels stay strictly inside cardRightX-1.5 and header subtitle scales to fit <= 194mm', () => {
  const samples = [
    { profileId: 'v3-m-4col', prefixA: 'http://192.168.1.100:8080/a/#', prefixB: 'http://192.168.1.100:8080/b/#' },
    { profileId: 'v4-l-4col', prefixA: 'https://azwosile.github.io/coverflip-qr/a/#', prefixB: 'https://azwosile.github.io/coverflip-qr/b/#' },
    { profileId: 'v5-l-4col', prefixA: 'https://azwosile.github.io/coverflip-qr/experiment/2026/reed-solomon/state-a/#', prefixB: 'https://azwosile.github.io/coverflip-qr/experiment/2026/reed-solomon/state-b/#' },
  ];
  const defaultUiSubtitle = '沿虚线合上左侧纯白折耳，再举起手机扫同一张码';
  const cjk24Subtitle = '沿虚线合上左侧纯白折耳再举起手机扫同一张二维码';

  for (const s of samples) {
    const sol = solveCoverFlip(s);
    const { r0, r1 } = sol.coverRectCanonical;

    for (const qrSizeMm of [80, 90, 100]) {
      const svg = buildFoldCardSvg(sol, { qrSizeMm, subtitle: defaultUiSubtitle });
      const cutMatch = svg.match(/<path data-layer="cut-outline"[^>]*d="M [^ ]+ [^ ]+ H ([0-9.]+) V/);
      const qzMatch = svg.match(/<rect data-layer="quiet-zone" x="([0-9.]+)" y="([0-9.]+)" width="([0-9.]+)"/);
      assert.ok(cutMatch && qzMatch, `Missing cut-outline or quiet-zone for ${s.profileId} ${qrSizeMm}mm`);
      const cardRightX = Number(cutMatch[1]);
      const qzRight = Number(qzMatch[1]) + Number(qzMatch[3]);

      const sideTextMatches = Array.from(
        svg.matchAll(/<text x="([^"]+)" y="([^"]+)" text-anchor="([^"]+)" class="cf-a4-side-lbl">([^<]+)<\/text>/g)
      );
      assert.equal(sideTextMatches.length, 2, `Expected 2 right-side labels for ${s.profileId} ${qrSizeMm}mm`);
      assert.equal(sideTextMatches[0][4], `r${r0}..r${r1}`);
      assert.equal(sideTextMatches[1][4], '安全带');
      for (const m of sideTextMatches) {
        const tx = Number(m[1]);
        assert.equal(m[3], 'end');
        assert.ok(
          tx <= cardRightX - 1.5,
          `${s.profileId} ${qrSizeMm}mm right label x=${tx} must be <= cardRightX-1.5 (${cardRightX - 1.5})`
        );
        assert.ok(
          tx > qzRight + 3.0,
          `${s.profileId} ${qrSizeMm}mm right label x=${tx} must clear quiet zone (${qzRight})`
        );
      }

      // Header subtitle shrinks font-size cleanly for 22-24 CJK subtitles so right edge stays <= 194 mm
      const subMatch = svg.match(
        /<text x="16" y="20\.5" data-role="header-subtitle" class="cf-a4-sub" style="font-size:([0-9.]+)px;">/
      );
      assert.ok(subMatch, `${s.profileId} ${qrSizeMm}mm default UI subtitle must have scaled inline font-size`);
      const subFs = Number(subMatch[1]);
      assert.ok(subFs >= 1.4 && subFs <= 2.75, `Expected scaled subtitle font-size in [1.4, 2.75], got ${subFs}`);

      const svg24 = buildFoldCardSvg(sol, { qrSizeMm, subtitle: cjk24Subtitle });
      const sub24Match = svg24.match(
        /<text x="16" y="20\.5" data-role="header-subtitle" class="cf-a4-sub" style="font-size:([0-9.]+)px;">/
      );
      assert.ok(sub24Match, `${s.profileId} ${qrSizeMm}mm 24-CJK subtitle must have scaled inline font-size`);
      assert.ok(Number(sub24Match[1]) <= subFs);

      // Empty subtitle keeps default .cf-a4-sub 2.95px without inline shrink
      const svgEmpty = buildFoldCardSvg(sol, { qrSizeMm, subtitle: '' });
      assert.ok(
        svgEmpty.includes('<text x="16" y="20.5" data-role="header-subtitle" class="cf-a4-sub">100% 实际尺寸打印'),
        `${s.profileId} ${qrSizeMm}mm empty subtitle should keep default 2.95px class styling`
      );
    }
  }
});
