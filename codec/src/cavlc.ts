/**
 * CAVLC (Context-Adaptive Variable-Length Coding) for H.264 Baseline profile.
 *
 * Tables are the normative VLC tables from ITU-T H.264 clause 9.2
 * (Tables 9-5, 9-7, 9-8, 9-9 and 9-10). Code tables in this file are stored
 * as (bit length, bit pattern) pairs in the same row/column layout used by
 * the syntax tables.
 */

import type { BitReader, BitWriter } from "./format.ts";

/** Zig-zag scan mapping: scan position -> raster coefficient index. */
export const ZIGZAG_SCAN = [0, 1, 4, 8, 5, 2, 3, 6, 9, 12, 13, 10, 7, 11, 14, 15] as const;

/** Inverse mapping: raster coefficient index -> scan position. */
export const ZIGZAG_INVERSE = (() => {
  const inv = new Uint8Array(16);
  for (let i = 0; i < 16; i++) inv[ZIGZAG_SCAN[i]] = i;
  return inv;
})();

// Table 9-5, chroma DC (nC = -1, 4:2:0). Rows: TotalCoeff 0..4, columns: TrailingOnes 0..3.
const CHROMA_DC_COEFF_TOKEN_LEN = [2, 0, 0, 0, 6, 1, 0, 0, 6, 6, 3, 0, 6, 7, 7, 6, 6, 8, 8, 7];
const CHROMA_DC_COEFF_TOKEN_BITS = [1, 0, 0, 0, 7, 1, 0, 0, 4, 6, 1, 0, 3, 3, 2, 5, 2, 3, 2, 0];

// Table 9-5, nC >= 0. Four columns (0<=nC<2, 2<=nC<4, 4<=nC<8, nC>=8),
// each 17 rows (TotalCoeff 0..16) x 4 TrailingOnes columns = 68 entries.
const COEFF_TOKEN_LEN = [
  1, 0, 0, 0, 6, 2, 0, 0, 8, 6, 3, 0, 9, 8, 7, 5, 10, 9, 8, 6, 11, 10, 9, 7, 13, 11, 10, 8, 13, 13,
  11, 9, 13, 13, 13, 10, 14, 14, 13, 11, 14, 14, 14, 13, 15, 15, 14, 14, 15, 15, 15, 14, 16, 15, 15,
  15, 16, 16, 16, 15, 16, 16, 16, 16, 16, 16, 16, 16, 2, 0, 0, 0, 6, 2, 0, 0, 6, 5, 3, 0, 7, 6, 6,
  4, 8, 6, 6, 4, 8, 7, 7, 5, 9, 8, 8, 6, 11, 9, 9, 6, 11, 11, 11, 7, 12, 11, 11, 9, 12, 12, 12, 11,
  12, 12, 12, 11, 13, 13, 13, 12, 13, 13, 13, 13, 13, 14, 13, 13, 14, 14, 14, 13, 14, 14, 14, 14, 4,
  0, 0, 0, 6, 4, 0, 0, 6, 5, 4, 0, 6, 5, 5, 4, 7, 5, 5, 4, 7, 5, 5, 4, 7, 6, 6, 4, 7, 6, 6, 4, 8, 7,
  7, 5, 8, 8, 7, 6, 9, 8, 8, 7, 9, 9, 8, 8, 9, 9, 9, 8, 10, 9, 9, 9, 10, 10, 10, 10, 10, 10, 10, 10,
  10, 10, 10, 10, 6, 0, 0, 0, 6, 6, 0, 0, 6, 6, 6, 0, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
  6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
  6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
];
const COEFF_TOKEN_BITS = [
  1, 0, 0, 0, 5, 1, 0, 0, 7, 4, 1, 0, 7, 6, 5, 3, 7, 6, 5, 3, 7, 6, 5, 4, 15, 6, 5, 4, 11, 14, 5, 4,
  8, 10, 13, 4, 15, 14, 9, 4, 11, 10, 13, 12, 15, 14, 9, 12, 11, 10, 13, 8, 15, 1, 9, 12, 11, 14,
  13, 8, 7, 10, 9, 12, 4, 6, 5, 8, 3, 0, 0, 0, 11, 2, 0, 0, 7, 7, 3, 0, 7, 10, 9, 5, 7, 6, 5, 4, 4,
  6, 5, 6, 7, 6, 5, 8, 15, 6, 5, 4, 11, 14, 13, 4, 15, 10, 9, 4, 11, 14, 13, 12, 8, 10, 9, 8, 15,
  14, 13, 12, 11, 10, 9, 12, 7, 11, 6, 8, 9, 8, 10, 1, 7, 6, 5, 4, 15, 0, 0, 0, 15, 14, 0, 0, 11,
  15, 13, 0, 8, 12, 14, 12, 15, 10, 11, 11, 11, 8, 9, 10, 9, 14, 13, 9, 8, 10, 9, 8, 15, 14, 13, 13,
  11, 14, 10, 12, 15, 10, 13, 12, 11, 14, 9, 12, 8, 10, 13, 8, 13, 7, 9, 12, 9, 12, 11, 10, 5, 8, 7,
  6, 1, 4, 3, 2, 3, 0, 0, 0, 0, 1, 0, 0, 4, 5, 6, 0, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
  20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43,
  44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63,
];

// Table 9-7: total_zeros for 4x4 blocks. Row = TotalCoeff - 1 (1..15), 16 columns.
const TOTAL_ZEROS_LEN = [
  1, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 9, 3, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 6, 6, 6, 6, 4, 3,
  3, 3, 4, 4, 3, 3, 4, 5, 5, 6, 5, 6, 5, 3, 4, 4, 3, 3, 3, 4, 3, 4, 5, 5, 5, 4, 4, 4, 3, 3, 3, 3, 3,
  4, 5, 4, 5, 6, 5, 3, 3, 3, 3, 3, 3, 4, 3, 6, 6, 5, 3, 3, 3, 2, 3, 4, 3, 6, 6, 4, 5, 3, 2, 2, 3, 3,
  6, 6, 6, 4, 2, 2, 3, 2, 5, 5, 5, 3, 2, 2, 2, 4, 4, 4, 3, 3, 1, 3, 4, 4, 2, 1, 3, 3, 3, 1, 2, 2, 2,
  1, 1, 1,
];
const TOTAL_ZEROS_BITS = [
  1, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 1, 7, 6, 5, 4, 3, 5, 4, 3, 2, 3, 2, 3, 2, 1, 0, 5, 7,
  6, 5, 4, 3, 4, 3, 2, 3, 2, 1, 1, 0, 3, 7, 5, 4, 6, 5, 4, 3, 3, 2, 2, 1, 0, 5, 4, 3, 7, 6, 5, 4, 3,
  2, 1, 1, 0, 1, 1, 7, 6, 5, 4, 3, 2, 1, 1, 0, 1, 1, 5, 4, 3, 3, 2, 1, 1, 0, 1, 1, 1, 3, 3, 2, 2, 1,
  0, 1, 0, 1, 3, 2, 1, 1, 1, 1, 0, 1, 3, 2, 1, 1, 0, 1, 1, 2, 1, 3, 0, 1, 1, 1, 1, 0, 1, 1, 1, 0, 1,
  1, 0, 1,
];

// Table 9-9 (2x2 chroma DC): Row = TotalCoeff - 1 (1..3), 4 columns.
const CHROMA_DC_TOTAL_ZEROS_LEN = [1, 2, 3, 3, 1, 2, 2, 0, 1, 1, 0, 0];
const CHROMA_DC_TOTAL_ZEROS_BITS = [1, 1, 1, 0, 1, 1, 0, 0, 1, 0, 0, 0];

// Table 9-10: run_before. Row = min(zerosLeft, 7) - 1, 16 columns (run 0..15).
const RUN_BEFORE_LEN = [
  1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 3, 2, 2, 3, 3, 3, 3, 2, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3, 3,
  3, 4, 5, 6, 7, 8, 9, 10, 11,
];
const RUN_BEFORE_BITS = [
  1, 0, 1, 1, 0, 3, 2, 1, 0, 3, 2, 1, 1, 0, 3, 2, 3, 2, 1, 0, 3, 0, 1, 3, 2, 5, 4, 7, 6, 5, 4, 3, 2,
  1, 1, 1, 1, 1, 1, 1, 1, 1,
];

const VLC_KEY = (len: number, bits: number): number => (len << 20) | bits;

// TOTAL_ZEROS_* and RUN_BEFORE_* are stored compactly (valid entries only, no
// row padding): row tc has 17-tc entries; row zerosLeft has zerosLeft+1 entries
// (15 for zerosLeft > 6).
const totalZerosRowOffset = (tc: number): number => 16 * (tc - 1) - ((tc - 1) * (tc - 2)) / 2;
const runBeforeRowOffset = (zerosLeft: number): number => ((zerosLeft - 1) * (zerosLeft + 2)) / 2;

function buildVlcMap(values: Map<number, number>, len: number, bits: number, value: number): void {
  if (len > 0) values.set(VLC_KEY(len, bits), value);
}

/** Decode one VLC symbol by widening the prefix until it matches a table entry. */
function readVlc(r: BitReader, map: Map<number, number>, maxLen: number): number {
  let code = 0;
  for (let len = 1; len <= maxLen; len++) {
    code = (code << 1) | r.readBit();
    const found = map.get(VLC_KEY(len, code));
    if (found !== undefined) return found;
  }
  throw new Error("CAVLC: invalid VLC code");
}

// --- Decoder lookup tables (built once at module load) ----------------------

const COEFF_TOKEN_DECODE: Map<number, number>[] = [];
for (let cat = 0; cat < 4; cat++) {
  const map = new Map<number, number>();
  for (let tc = 0; tc <= 16; tc++) {
    for (let t1 = 0; t1 <= 3; t1++) {
      const idx = cat * 68 + tc * 4 + t1;
      buildVlcMap(map, COEFF_TOKEN_LEN[idx], COEFF_TOKEN_BITS[idx], tc * 4 + t1);
    }
  }
  COEFF_TOKEN_DECODE.push(map);
}

const CHROMA_DC_TOKEN_DECODE = new Map<number, number>();
for (let tc = 0; tc <= 4; tc++) {
  for (let t1 = 0; t1 <= 3; t1++) {
    const idx = tc * 4 + t1;
    buildVlcMap(
      CHROMA_DC_TOKEN_DECODE,
      CHROMA_DC_COEFF_TOKEN_LEN[idx],
      CHROMA_DC_COEFF_TOKEN_BITS[idx],
      tc * 4 + t1,
    );
  }
}

// TOTAL_ZEROS_DECODE[tc] maps VLC prefix -> total zeros. Index 0 is unused.
const TOTAL_ZEROS_DECODE: Map<number, number>[] = [new Map()];
for (let tc = 1; tc <= 15; tc++) {
  const map = new Map<number, number>();
  const row = totalZerosRowOffset(tc);
  for (let tz = 0; tz <= 16 - tc; tz++) {
    const idx = row + tz;
    buildVlcMap(map, TOTAL_ZEROS_LEN[idx], TOTAL_ZEROS_BITS[idx], tz);
  }
  TOTAL_ZEROS_DECODE.push(map);
}

const CHROMA_DC_TOTAL_ZEROS_DECODE: Map<number, number>[] = [new Map()];
for (let tc = 1; tc <= 3; tc++) {
  const map = new Map<number, number>();
  const row = tc - 1;
  for (let tz = 0; tz <= 4 - tc; tz++) {
    const idx = row * 4 + tz;
    buildVlcMap(map, CHROMA_DC_TOTAL_ZEROS_LEN[idx], CHROMA_DC_TOTAL_ZEROS_BITS[idx], tz);
  }
  CHROMA_DC_TOTAL_ZEROS_DECODE.push(map);
}

// RUN_BEFORE_DECODE[zerosLeft] maps VLC prefix -> run_before. 0 is unused.
const RUN_BEFORE_DECODE: Map<number, number>[] = [new Map()];
for (let zl = 1; zl <= 7; zl++) {
  const map = new Map<number, number>();
  const row = runBeforeRowOffset(zl);
  const maxRun = zl === 7 ? 14 : zl;
  for (let run = 0; run <= maxRun; run++) {
    const idx = row + run;
    buildVlcMap(map, RUN_BEFORE_LEN[idx], RUN_BEFORE_BITS[idx], run);
  }
  RUN_BEFORE_DECODE.push(map);
}

function coeffTokenCategory(nC: number): number {
  if (nC < 2) return 0;
  if (nC < 4) return 1;
  if (nC < 8) return 2;
  return 3;
}

function writeLevelCode(w: BitWriter, code: number, suffixLength: number): void {
  if (suffixLength === 0) {
    if (code < 14) {
      // code zero bits followed by the stop bit 1.
      w.writeBits(1, code + 1);
      return;
    }
    if (code < 30) {
      w.writeBits(1, 15);
      w.writeBits(code - 14, 4);
      return;
    }
    const escapeBits = code - 30;
    if (escapeBits >= 4096) throw new Error("CAVLC: Baseline level escape overflow");
    w.writeBits(1, 16);
    w.writeBits(escapeBits, 12);
    return;
  }
  const limit = 15 << suffixLength;
  if (code < limit) {
    const prefix = code >> suffixLength;
    w.writeBits(1, prefix + 1);
    w.writeBits(code & ((1 << suffixLength) - 1), suffixLength);
    return;
  }
  const escapeBits = code - limit;
  if (escapeBits >= 4096) throw new Error("CAVLC: Baseline level escape overflow");
  w.writeBits(1, 16);
  w.writeBits(escapeBits, 12);
}

function nextSuffixLength(suffixLength: number, absLevel: number): number {
  let next = suffixLength;
  if (next === 0) next = 1;
  if (absLevel > 3 << (next - 1)) next = Math.min(6, next + 1);
  return next;
}

// Scratch buffers reused by writeResidualBlock (entropy coding is synchronous
// and single-threaded per isolate, so this removes all per-block allocations).
const nzPosScratch = new Int32Array(16);
const nzValScratch = new Int32Array(16);

/**
 * Encode one residual block. `scan` holds coefficient levels in scan order
 * (length = maxCoeff). Levels must already be clipped to +/-2000 by the
 * quantizer so every value fits the Baseline level prefix.
 */
export function writeResidualBlock(
  w: BitWriter,
  scan: Int32Array | number[],
  maxCoeff: number,
  nC: number,
  chromaDc = false,
): number {
  let totalCoeff = 0;
  // Walk from highest to lowest frequency: the arrays are already in the
  // reverse scan order required for levels and trailing ones.
  for (let i = maxCoeff - 1; i >= 0; i--) {
    const v = scan[i] | 0;
    if (v !== 0) {
      nzPosScratch[totalCoeff] = i;
      nzValScratch[totalCoeff] = v;
      totalCoeff++;
    }
  }
  let trailingOnes = 0;
  while (
    trailingOnes < 3 &&
    trailingOnes < totalCoeff &&
    (nzValScratch[trailingOnes] === 1 || nzValScratch[trailingOnes] === -1)
  ) {
    trailingOnes++;
  }

  if (chromaDc) {
    const idx = totalCoeff * 4 + trailingOnes;
    const len = CHROMA_DC_COEFF_TOKEN_LEN[idx];
    if (len === 0) throw new Error("CAVLC: invalid chroma DC coeff_token");
    w.writeBits(CHROMA_DC_COEFF_TOKEN_BITS[idx], len);
  } else {
    const cat = coeffTokenCategory(nC);
    const idx = cat * 68 + totalCoeff * 4 + trailingOnes;
    const len = COEFF_TOKEN_LEN[idx];
    if (len === 0)
      throw new Error(`CAVLC: invalid coeff_token tc=${totalCoeff} t1=${trailingOnes}`);
    w.writeBits(COEFF_TOKEN_BITS[idx], len);
  }
  if (totalCoeff === 0) return 0;

  // Trailing one signs: 0 = +1, 1 = -1, emitted as one combined field.
  let signBits = 0;
  for (let i = 0; i < trailingOnes; i++) signBits = (signBits << 1) | (nzValScratch[i] < 0 ? 1 : 0);
  if (trailingOnes > 0) w.writeBits(signBits, trailingOnes);

  let suffixLength = totalCoeff > 10 && trailingOnes < 3 ? 1 : 0;
  for (let i = trailingOnes; i < totalCoeff; i++) {
    const level = nzValScratch[i];
    const absLevel = level < 0 ? -level : level;
    // Inverse of the clause 9.2.2 mapping: +L -> 2L-2, -L -> 2L-1.
    let code = absLevel * 2 - (level < 0 ? 1 : 2);
    if (i === trailingOnes && trailingOnes < 3) code -= 2;
    writeLevelCode(w, code, suffixLength);
    suffixLength = nextSuffixLength(suffixLength, absLevel);
  }

  let totalZeros = 0;
  if (totalCoeff < maxCoeff) {
    totalZeros = nzPosScratch[0] + 1 - totalCoeff;
    if (chromaDc) {
      const idx = (totalCoeff - 1) * 4 + totalZeros;
      w.writeBits(CHROMA_DC_TOTAL_ZEROS_BITS[idx], CHROMA_DC_TOTAL_ZEROS_LEN[idx]);
    } else {
      const idx = totalZerosRowOffset(totalCoeff) + totalZeros;
      w.writeBits(TOTAL_ZEROS_BITS[idx], TOTAL_ZEROS_LEN[idx]);
    }
  }

  let zerosLeft = totalZeros;
  for (let i = 0; i < totalCoeff - 1; i++) {
    const run = nzPosScratch[i] - nzPosScratch[i + 1] - 1;
    if (zerosLeft > 0) {
      const zl = zerosLeft < 7 ? zerosLeft : 7;
      const idx = runBeforeRowOffset(zl) + run;
      const len = RUN_BEFORE_LEN[idx];
      if (len === 0) throw new Error("CAVLC: run_before out of range");
      w.writeBits(RUN_BEFORE_BITS[idx], len);
      zerosLeft -= run;
    } else if (run !== 0) {
      throw new Error("CAVLC: internal run_before inconsistency");
    }
  }
  return totalCoeff;
}

export interface DecodedResidualBlock {
  /** Coefficients in scan order (length maxCoeff). */
  coeffs: Int32Array;
  totalCoeff: number;
}

/** Decode one CAVLC residual block. */
export function readResidualBlock(
  r: BitReader,
  maxCoeff: number,
  nC: number,
  chromaDc = false,
): DecodedResidualBlock {
  let token: number;
  if (chromaDc) {
    token = readVlc(r, CHROMA_DC_TOKEN_DECODE, 8);
  } else {
    token = readVlc(r, COEFF_TOKEN_DECODE[coeffTokenCategory(nC)], 16);
  }
  const totalCoeff = token >> 2;
  const trailingOnes = token & 3;
  const coeffs = new Int32Array(maxCoeff);
  if (totalCoeff === 0) return { coeffs, totalCoeff };
  if (totalCoeff > maxCoeff) throw new Error("CAVLC: TotalCoeff exceeds block size");

  const levelsRev = new Int32Array(totalCoeff);
  for (let i = 0; i < trailingOnes; i++) levelsRev[i] = r.readBit() ? -1 : 1;

  let suffixLength = totalCoeff > 10 && trailingOnes < 3 ? 1 : 0;
  for (let i = trailingOnes; i < totalCoeff; i++) {
    let prefix = 0;
    while (r.readBit() === 0) {
      prefix++;
      if (prefix > 23) throw new Error("CAVLC: level prefix too long");
    }
    let suffixSize: number;
    if (prefix >= 15) suffixSize = prefix - 3;
    else if (prefix === 14 && suffixLength === 0) suffixSize = 4;
    else suffixSize = suffixLength;
    const suffix = suffixSize > 0 ? r.readBits(suffixSize) : 0;

    let code = Math.min(15, prefix) << suffixLength;
    if (prefix >= 15 && suffixLength === 0) code += 15;
    if (prefix >= 16) code += (1 << (prefix - 3)) - 4096;
    code += suffix;
    if (i === trailingOnes && trailingOnes < 3) code += 2;
    const level = code % 2 === 0 ? (code + 2) >> 1 : -((code + 1) >> 1);
    levelsRev[i] = level;
    suffixLength = nextSuffixLength(suffixLength, Math.abs(level));
  }

  let zerosLeft = 0;
  if (totalCoeff < maxCoeff) {
    if (chromaDc) {
      zerosLeft = readVlc(r, CHROMA_DC_TOTAL_ZEROS_DECODE[totalCoeff], 5);
    } else {
      zerosLeft = readVlc(r, TOTAL_ZEROS_DECODE[totalCoeff], 9);
    }
  }
  const totalZeros = zerosLeft;
  let pos = totalCoeff + totalZeros - 1;
  if (pos >= maxCoeff) throw new Error("CAVLC: coefficient positions exceed block");
  coeffs[pos] = levelsRev[0];
  for (let i = 1; i < totalCoeff; i++) {
    let run = 0;
    if (zerosLeft > 0) {
      const decoded = readVlc(r, RUN_BEFORE_DECODE[Math.min(zerosLeft, 7)], 11);
      run = decoded;
      zerosLeft -= run;
      if (zerosLeft < 0) throw new Error("CAVLC: negative zeros left");
    } else if (pos - 1 < 0) {
      throw new Error("CAVLC: run_before overrun");
    }
    pos -= run + 1;
    if (pos < 0) throw new Error("CAVLC: run_before overrun");
    coeffs[pos] = levelsRev[i];
  }
  return { coeffs, totalCoeff };
}

/** Gather a raster-order 16-coefficient block into zig-zag scan order. */
export function rasterToScan16(raster: Int32Array | number[], out?: Int32Array): Int32Array {
  const dst = out ?? new Int32Array(16);
  for (let k = 0; k < 16; k++) dst[k] = raster[ZIGZAG_SCAN[k]] | 0;
  return dst;
}

/** Gather the 15 AC coefficients (scan positions 1..15) into scan order. */
export function rasterToScanAC15(raster: Int32Array | number[], out?: Int32Array): Int32Array {
  const dst = out ?? new Int32Array(15);
  for (let k = 0; k < 15; k++) dst[k] = raster[ZIGZAG_SCAN[k + 1]] | 0;
  return dst;
}

/** Scatter a 16-coefficient scan-order block into a raster-order block. */
export function scanToRaster16(scan: Int32Array | number[], out: Int32Array): void {
  out.fill(0);
  for (let k = 0; k < 16; k++) out[ZIGZAG_SCAN[k]] = scan[k] | 0;
}

/** Scatter 15 AC scan coefficients; leaves DC (index 0) untouched. */
export function scanACToRaster15(scan: Int32Array | number[], out: Int32Array): void {
  for (let k = 0; k < 15; k++) out[ZIGZAG_SCAN[k + 1]] = scan[k] | 0;
}

/** Context for predicting nC from already-coded neighbour blocks. */
export interface NCProvider {
  /** Non-zero count of the left neighbour block, or -1 when unavailable. */
  left: () => number;
  /** Non-zero count of the top neighbour block, or -1 when unavailable. */
  top: () => number;
}

export function combineNC(nA: number, nB: number): number {
  const hasA = nA >= 0;
  const hasB = nB >= 0;
  const a = hasA ? nA : 0;
  const b = hasB ? nB : 0;
  if (hasA && hasB) return (a + b + 1) >> 1;
  if (hasA) return a;
  if (hasB) return b;
  return 0;
}
