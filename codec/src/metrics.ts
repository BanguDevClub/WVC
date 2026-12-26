/**
 * Full-reference objective quality metrics used by the benchmark harness and
 * the interactive paper. PSNR is measured over all YUV 4:2:0 samples; SSIM is
 * the 8x8 block-window luminance SSIM used by x264-style metrics.
 */

import type { YuvFrame } from "./types.ts";

const C1 = (0.01 * 255) ** 2; // 6.5025
const C2 = (0.03 * 255) ** 2; // 20.25

/** PSNR over all Y, U and V samples (average MSE across the three planes). */
export function computePsnrYuv(source: YuvFrame, decoded: YuvFrame): number {
  if (
    source.width !== decoded.width ||
    source.height !== decoded.height ||
    source.y.length !== decoded.y.length ||
    source.u.length !== decoded.u.length ||
    source.v.length !== decoded.v.length
  ) {
    throw new Error("computePsnrYuv: frame dimensions do not match");
  }
  let sse = 0;
  for (let i = 0; i < source.y.length; i++) {
    const d = source.y[i] - decoded.y[i];
    sse += d * d;
  }
  for (let i = 0; i < source.u.length; i++) {
    const du = source.u[i] - decoded.u[i];
    const dv = source.v[i] - decoded.v[i];
    sse += du * du + dv * dv;
  }
  const samples = source.y.length + source.u.length + source.v.length;
  const mse = sse / samples;
  if (mse === 0) return 100;
  return 10 * Math.log10((255 * 255) / mse);
}

/** PSNR on the luma plane only. */
export function computePsnrY(source: YuvFrame, decoded: YuvFrame): number {
  let sse = 0;
  for (let i = 0; i < source.y.length; i++) {
    const d = source.y[i] - decoded.y[i];
    sse += d * d;
  }
  const mse = sse / source.y.length;
  if (mse === 0) return 100;
  return 10 * Math.log10((255 * 255) / mse);
}

/** 8x8 block-window SSIM on the luma plane (uniform window, population stats). */
export function computeSsimY(source: YuvFrame, decoded: YuvFrame): number {
  const w = source.width;
  const h = source.height;
  if (w !== decoded.width || h !== decoded.height) {
    throw new Error("computeSsimY: frame dimensions do not match");
  }
  const a = source.y;
  const b = decoded.y;
  const blocksX = Math.floor(w / 8);
  const blocksY = Math.floor(h / 8);
  if (blocksX === 0 || blocksY === 0) return 1;
  let total = 0;
  let count = 0;
  const n = 64;
  for (let by = 0; by < blocksY; by++) {
    for (let bx = 0; bx < blocksX; bx++) {
      let sumA = 0;
      let sumB = 0;
      let sumAA = 0;
      let sumBB = 0;
      let sumAB = 0;
      const x0 = bx * 8;
      const y0 = by * 8;
      for (let py = 0; py < 8; py++) {
        const row = (y0 + py) * w + x0;
        for (let px = 0; px < 8; px++) {
          const va = a[row + px];
          const vb = b[row + px];
          sumA += va;
          sumB += vb;
          sumAA += va * va;
          sumBB += vb * vb;
          sumAB += va * vb;
        }
      }
      const muA = sumA / n;
      const muB = sumB / n;
      const varA = sumAA / n - muA * muA;
      const varB = sumBB / n - muB * muB;
      const cov = sumAB / n - muA * muB;
      total +=
        ((2 * muA * muB + C1) * (2 * cov + C2)) /
        ((muA * muA + muB * muB + C1) * (varA + varB + C2));
      count++;
    }
  }
  return total / count;
}

export interface QualityMetrics {
  psnrYuv: number;
  psnrY: number;
  ssimY: number;
  quality: number;
}

/**
 * Composite quality score in [0, 100]:
 *   0.5 * SSIM_Y * 100
 * + 0.5 * clamp((PSNR_YUV - 25) / 20, 0, 1) * 100
 * The 25-45 dB PSNR anchors keep typical QP-26 results discriminative.
 */
export function compositeQuality(psnrYuv: number, ssimY: number): number {
  const psnrScore = Math.max(0, Math.min(1, (psnrYuv - 25) / 20));
  return 50 * ssimY + 50 * psnrScore;
}

export function computeQualityMetrics(source: YuvFrame, decoded: YuvFrame): QualityMetrics {
  const psnrYuv = computePsnrYuv(source, decoded);
  const psnrY = computePsnrY(source, decoded);
  const ssimY = computeSsimY(source, decoded);
  return { psnrYuv, psnrY, ssimY, quality: compositeQuality(psnrYuv, ssimY) };
}
