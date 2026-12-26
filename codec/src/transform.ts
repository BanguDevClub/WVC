/**
 * H.264/AVC integer transforms, quantization, inverse quantization and the
 * chroma QP mapping. All arithmetic is integer so the WebGPU and CPU backends
 * produce bit-identical reconstructions.
 *
 * Normative basis: ITU-T H.264 clauses 8.5.9 (4x4 inverse transform), 8.5.10
 * (Intra16x16 DC Hadamard), 8.5.11 (chroma DC Hadamard), 8.5.12/13 (scaling).
 */

/** LevelScale4x4 (Table 8-15), indexed [qp % 6][position class]. */
export const LEVEL_SCALE: readonly (readonly number[])[] = [
  [10, 13, 16],
  [11, 14, 18],
  [13, 16, 20],
  [14, 18, 23],
  [16, 20, 25],
  [18, 23, 29],
];

/** Forward quantizer multipliers indexed [qp % 6][position class]. */
export const QUANT_MF: readonly (readonly number[])[] = [
  [13107, 5243, 8066],
  [11916, 4660, 7490],
  [10082, 4194, 6554],
  [9362, 3647, 5825],
  [8192, 3355, 5243],
  [7282, 2893, 4559],
];

const MAX_CAVLC_LEVEL = 2000;

/** Position class for a raster index in a 4x4 block: 0=(even,even), 2=(odd,odd), else 1. */
export function coeffClass(index: number): number {
  const r = index >> 2;
  const c = index & 3;
  if ((r & 1) === 0 && (c & 1) === 0) return 0;
  if ((r & 1) === 1 && (c & 1) === 1) return 2;
  return 1;
}

/** Table 8-15 chroma QP mapping for 4:2:0. */
export function chromaQp(qp: number): number {
  if (qp < 30) return qp;
  const map = [
    29, 30, 31, 32, 32, 33, 34, 34, 35, 35, 36, 36, 37, 37, 37, 38, 38, 38, 39, 39, 39, 39,
  ];
  return map[Math.min(qp, 51) - 30];
}

function fwd1d(x0: number, x1: number, x2: number, x3: number): [number, number, number, number] {
  const s0 = x0 + x3;
  const s1 = x1 + x2;
  const s2 = x1 - x2;
  const s3 = x0 - x3;
  return [s0 + s1, 2 * s3 + s2, s0 - s1, s3 - 2 * s2];
}

function inv1d(x0: number, x1: number, x2: number, x3: number): [number, number, number, number] {
  const z0 = x0 + x2;
  const z1 = x0 - x2;
  const z2 = (x1 >> 1) - x3;
  const z3 = x1 + (x3 >> 1);
  return [z0 + z3, z1 + z2, z1 - z2, z0 - z3];
}

/** Forward 4x4 integer transform: W = Cf * X * Cf^T (clause 8.5.9.1). */
export function forwardTransform4x4(residual: ArrayLike<number>, out: Int32Array): void {
  const t = new Int32Array(16);
  for (let r = 0; r < 4; r++) {
    const o = r * 4;
    const y = fwd1d(residual[o], residual[o + 1], residual[o + 2], residual[o + 3]);
    t[o] = y[0];
    t[o + 1] = y[1];
    t[o + 2] = y[2];
    t[o + 3] = y[3];
  }
  for (let c = 0; c < 4; c++) {
    const y = fwd1d(t[c], t[4 + c], t[8 + c], t[12 + c]);
    out[c] = y[0];
    out[4 + c] = y[1];
    out[8 + c] = y[2];
    out[12 + c] = y[3];
  }
}

/** Inverse 4x4 integer transform (clause 8.5.9.2), including rounding and >>6. */
export function inverseTransform4x4(coeff: ArrayLike<number>, out: Int32Array): void {
  const t = new Int32Array(16);
  for (let i = 0; i < 16; i++) t[i] = coeff[i] | 0;
  t[0] += 32;
  for (let r = 0; r < 4; r++) {
    const o = r * 4;
    const y = inv1d(t[o], t[o + 1], t[o + 2], t[o + 3]);
    t[o] = y[0];
    t[o + 1] = y[1];
    t[o + 2] = y[2];
    t[o + 3] = y[3];
  }
  for (let c = 0; c < 4; c++) {
    const y = inv1d(t[c], t[4 + c], t[8 + c], t[12 + c]);
    out[c] = y[0] >> 6;
    out[4 + c] = y[1] >> 6;
    out[8 + c] = y[2] >> 6;
    out[12 + c] = y[3] >> 6;
  }
}

/** 4x4 Hadamard transform (forward and inverse share the same butterfly). */
export function hadamard4x4(input: ArrayLike<number>, out: Int32Array): void {
  const t = new Int32Array(16);
  const h1 = (a: number, b: number, c: number, d: number): [number, number, number, number] => [
    a + b + c + d,
    a + b - c - d,
    a - b - c + d,
    a - b + c - d,
  ];
  for (let r = 0; r < 4; r++) {
    const o = r * 4;
    const y = h1(input[o], input[o + 1], input[o + 2], input[o + 3]);
    t[o] = y[0];
    t[o + 1] = y[1];
    t[o + 2] = y[2];
    t[o + 3] = y[3];
  }
  for (let c = 0; c < 4; c++) {
    const y = h1(t[c], t[4 + c], t[8 + c], t[12 + c]);
    out[c] = y[0];
    out[4 + c] = y[1];
    out[8 + c] = y[2];
    out[12 + c] = y[3];
  }
}

/** 2x2 chroma DC Hadamard transform (forward and inverse share the butterfly). */
export function hadamard2x2(
  a: number,
  b: number,
  c: number,
  d: number,
): [number, number, number, number] {
  return [a + b + c + d, a - b + c - d, a + b - c - d, a - b - c + d];
}

function roundDivSigned(value: number, denom: number): number {
  const sign = value < 0 ? -1 : 1;
  const magnitude = Math.abs(value);
  return sign * Math.floor((magnitude + (denom >> 1)) / denom);
}

/** Forward quantize a 4x4 block of transform coefficients into levels. */
export function quantize4x4(coeff: ArrayLike<number>, qp: number, out: Int32Array): void {
  const qpPer = Math.floor(qp / 6);
  const qpRem = qp % 6;
  const qbits = 15 + qpPer;
  const bias = 1 << (qbits - 1);
  for (let k = 0; k < 16; k++) {
    const w = coeff[k];
    const mf = QUANT_MF[qpRem][coeffClass(k)];
    let z = (Math.abs(w) * mf + bias) >> qbits;
    z = Math.min(z, MAX_CAVLC_LEVEL);
    out[k] = w < 0 ? -z : z;
  }
}

/** Inverse quantize a 4x4 block of levels into transform coefficients. */
export function dequantize4x4(levels: ArrayLike<number>, qp: number, out: Int32Array): void {
  const qpPer = Math.floor(qp / 6);
  const qpRem = qp % 6;
  for (let k = 0; k < 16; k++) {
    const z = levels[k] | 0;
    const ls = LEVEL_SCALE[qpRem][coeffClass(k)] * 16;
    if (qpPer >= 4) out[k] = (z * ls) << (qpPer - 4);
    else out[k] = (z * ls + (1 << (3 - qpPer))) >> (4 - qpPer);
  }
}

function lumaDcQuantDenom(qp: number): number {
  return LEVEL_SCALE[qp % 6][0] << Math.floor(qp / 6);
}

/** Forward quantize the 4x4 Intra16x16 luma DC block (Hadamard output, raster order). */
export function quantizeLumaDc(coeff: ArrayLike<number>, qp: number, out: Int32Array): void {
  const denom = lumaDcQuantDenom(qp);
  for (let k = 0; k < 16; k++) {
    const v = roundDivSigned(coeff[k], denom);
    out[k] = Math.max(-MAX_CAVLC_LEVEL, Math.min(MAX_CAVLC_LEVEL, v));
  }
}

/** Inverse quantize the 4x4 Intra16x16 luma DC block. */
export function dequantizeLumaDc(levels: ArrayLike<number>, qp: number, out: Int32Array): void {
  const qpPer = Math.floor(qp / 6);
  const qpRem = qp % 6;
  const ls = LEVEL_SCALE[qpRem][0] * 16;
  for (let k = 0; k < 16; k++) {
    const z = levels[k] | 0;
    if (qpPer >= 6) out[k] = (z * ls) << (qpPer - 6);
    else out[k] = (z * ls + (1 << (5 - qpPer))) >> (6 - qpPer);
  }
}

/** Forward quantize 2x2 chroma DC values (Hadamard output, raster order). */
export function quantizeChromaDc(coeff: ArrayLike<number>, qpc: number, out: Int32Array): void {
  const denom = LEVEL_SCALE[qpc % 6][0] << Math.floor(qpc / 6);
  for (let k = 0; k < 4; k++) {
    const abs = Math.abs(coeff[k]);
    const z = Math.floor((2 * abs + (denom >> 1)) / denom);
    const clamped = Math.min(z, MAX_CAVLC_LEVEL);
    out[k] = coeff[k] < 0 ? -clamped : clamped;
  }
}

/** Inverse quantize 2x2 chroma DC levels (no rounding bias, matching clause 8.5.11). */
export function dequantizeChromaDc(levels: ArrayLike<number>, qpc: number, out: Int32Array): void {
  const qpPer = Math.floor(qpc / 6);
  const qpRem = qpc % 6;
  const ls = LEVEL_SCALE[qpRem][0] * 16;
  for (let k = 0; k < 4; k++) {
    const z = levels[k] | 0;
    if (qpPer >= 5) out[k] = (z * ls) << (qpPer - 5);
    else out[k] = (z * ls) >> (5 - qpPer);
  }
}

export function clampPixel(value: number): number {
  return value < 0 ? 0 : value > 255 ? 255 : value;
}

/** Helper: clamp an arbitrary integer into [-MAX_CAVLC_LEVEL, MAX_CAVLC_LEVEL]. */
export function clampLevel(value: number): number {
  return Math.max(-MAX_CAVLC_LEVEL, Math.min(MAX_CAVLC_LEVEL, value));
}
