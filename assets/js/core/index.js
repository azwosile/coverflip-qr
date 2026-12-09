/**
 * CoverFlip-QR Core Math & QR Rendering Kernel — Unified Public Entrypoint
 * Zero external dependencies, works identically in Node.js (ESM) and modern browsers.
 */

export {
  GF_POLY,
  GF_EXP,
  GF_LOG,
  POPCOUNT_8,
  popcount8,
  gfAdd,
  gfSub,
  gfMul,
  gfDiv,
  gfInv,
  gfPow,
  gfPolyScale,
  gfPolyAdd,
  gfPolyMul,
  gfPolyEval,
  gfPolyDivMod,
  solveF2,
  solveF2MultiRhs,
} from './gf256.js';

export {
  rsGeneratorPoly,
  rsEncode,
  rsSyndromes,
  rsHasError,
  rsDecode,
} from './rs.js';

export {
  VERSION_SPECS,
  EC_LEVEL_BITS,
  FORMAT_XOR_MASK,
  FORMAT_BCH_GEN,
  FORBIDDEN_MASKS,
  isHighRiskFormatMask,
  getAllowedMasks,
  encodeFormatInfo,
  decodeFormatInfo,
  maskBit,
  getFormatCoordsCopy1,
  getFormatCoordsCopy2,
  getQrLayout,
  validatePrintableAscii,
  encodeByteMode,
  decodeByteMode,
  renderCodewordsToMatrix,
  extractCodewordsFromMatrix,
  readFormatBitsFromMatrix,
  computePenaltyBreakdown,
  computePenaltyScore,
  rotateCoordCW,
  rotateMatrixCW,
  rotateRectCW,
  hammingDistance,
} from './qr-spec.js';

export {
  MODULE_ROLE,
  PROFILES,
  PROFILE_ORDER,
  CoverFlipError,
  recommendProfile,
  computeProfileGeometry,
  inspectUrlPairDiff,
  solveCoverFlip,
  evaluateCoveredState,
} from './solver.js';

export {
  ROLE_COLORS,
  renderQrToCanvas,
  buildQrSvg,
  buildFoldCardSvg,
} from './qr-render.js';
