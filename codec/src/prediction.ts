/**
 * Intra prediction (Intra_16x16 luma, 4:2:0 chroma) and inter prediction
 * helpers shared by the CPU reference backend. Mirrors the WGSL functions in
 * codec/src/gpu/wgsl.
 */

import { clampPixel } from "./transform.ts";

/** Block index in the 4x4 luma block scan order used by CAVLC and cbp groups. */
export const BLOCK_ROW = [0, 0, 1, 1, 0, 0, 1, 1, 2, 2, 3, 3, 2, 2, 3, 3] as const;
export const BLOCK_COL = [0, 1, 0, 1, 2, 3, 2, 3, 0, 1, 0, 1, 2, 3, 2, 3] as const;
export const BLOCK_INDEX_AT = [
  [0, 1, 4, 5],
  [2, 3, 6, 7],
  [8, 9, 12, 13],
  [10, 11, 14, 15],
] as const;

export const INTRA16_VERTICAL = 0;
export const INTRA16_HORIZONTAL = 1;
export const INTRA16_DC = 2;
export const INTRA16_PLANE = 3;

export const CHROMA_DC = 0;
export const CHROMA_HORIZONTAL = 1;
export const CHROMA_VERTICAL = 2;
export const CHROMA_PLANE = 3;

export interface IntraReference {
  top: Int32Array; // length 16 (luma) or 8 (chroma)
  left: Int32Array;
  topLeft: number;
  topAvail: boolean;
  leftAvail: boolean;
}

export function createIntraReference(size: number): IntraReference {
  return {
    top: new Int32Array(size),
    left: new Int32Array(size),
    topLeft: 128,
    topAvail: false,
    leftAvail: false,
  };
}

/**
 * Whether an Intra_16x16 luma mode is allowed with the available neighbours.
 * WVC restricts boundary macroblocks to DC, which keeps every mode's reference
 * samples valid.
 */
export function allowedLumaModes(topAvail: boolean, leftAvail: boolean, out: boolean[]): number {
  out[0] = false;
  out[1] = false;
  out[2] = true;
  out[3] = false;
  if (!topAvail || !leftAvail) return 1;
  out[0] = true;
  out[1] = true;
  out[3] = true;
  return 4;
}

/**
 * Chroma mode numbering differs from luma: 0=DC, 1=Horizontal, 2=Vertical,
 * 3=Plane. Boundary macroblocks therefore fall back to mode 0 (DC).
 */
export function allowedChromaModes(topAvail: boolean, leftAvail: boolean, out: boolean[]): number {
  out[0] = true;
  out[1] = false;
  out[2] = false;
  out[3] = false;
  if (!topAvail || !leftAvail) return 1;
  out[1] = true;
  out[2] = true;
  out[3] = true;
  return 4;
}

export function lumaDcValue(ref: IntraReference): number {
  let sum = 0;
  if (ref.topAvail) for (let i = 0; i < 16; i++) sum += ref.top[i];
  if (ref.leftAvail) for (let i = 0; i < 16; i++) sum += ref.left[i];
  if (ref.topAvail && ref.leftAvail) return (sum + 16) >> 5;
  if (ref.topAvail || ref.leftAvail) return (sum + 8) >> 4;
  return 128;
}

/** Predict a 16x16 luma block into a 256-sample raster buffer. */
export function predictIntra16(mode: number, ref: IntraReference, out: Int32Array): void {
  if (mode === INTRA16_VERTICAL) {
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) out[y * 16 + x] = ref.top[x];
    }
    return;
  }
  if (mode === INTRA16_HORIZONTAL) {
    for (let y = 0; y < 16; y++) {
      const l = ref.left[y];
      for (let x = 0; x < 16; x++) out[y * 16 + x] = l;
    }
    return;
  }
  if (mode === INTRA16_PLANE) {
    let iH = 0;
    let iV = 0;
    for (let i = 0; i < 8; i++) {
      const topLeftH = i === 7 ? ref.topLeft : ref.top[6 - i];
      iH += (i + 1) * (ref.top[8 + i] - topLeftH);
      const topLeftV = i === 7 ? ref.topLeft : ref.left[6 - i];
      iV += (i + 1) * (ref.left[8 + i] - topLeftV);
    }
    const a = 16 * (ref.top[15] + ref.left[15]);
    const b = (5 * iH + 32) >> 6;
    const c = (5 * iV + 32) >> 6;
    for (let y = 0; y < 16; y++) {
      for (let x = 0; x < 16; x++) {
        out[y * 16 + x] = clampPixel((a + b * (x - 7) + c * (y - 7) + 16) >> 5);
      }
    }
    return;
  }
  out.fill(lumaDcValue(ref));
}

export function chromaDcSubblock(ref: IntraReference, blockX: number, blockY: number): number {
  // Section 8.3.4.1: each 4x4 sub-block has its own DC predictor.
  let useTop = false;
  let useLeft = false;
  if (blockY === 0 && blockX === 0) {
    useTop = ref.topAvail;
    useLeft = ref.leftAvail;
  } else if (blockY === 0) {
    if (ref.topAvail) useTop = true;
    else if (ref.leftAvail) useLeft = true;
  } else if (blockX === 0) {
    if (ref.leftAvail) useLeft = true;
    else if (ref.topAvail) useTop = true;
  } else {
    useTop = ref.topAvail;
    useLeft = ref.leftAvail;
  }
  let sum = 0;
  let count = 0;
  const x0 = blockX * 4;
  const y0 = blockY * 4;
  if (useTop) {
    for (let i = x0; i < x0 + 4; i++) {
      sum += ref.top[i];
      count++;
    }
  }
  if (useLeft) {
    for (let i = y0; i < y0 + 4; i++) {
      sum += ref.left[i];
      count++;
    }
  }
  if (count === 0) return 128;
  return ((sum + (count >> 1)) / count) | 0;
}

/** Predict an 8x8 chroma block into a 64-sample raster buffer. */
export function predictChroma(mode: number, ref: IntraReference, out: Int32Array): void {
  if (mode === CHROMA_VERTICAL) {
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) out[y * 8 + x] = ref.top[x];
    }
    return;
  }
  if (mode === CHROMA_HORIZONTAL) {
    for (let y = 0; y < 8; y++) {
      const l = ref.left[y];
      for (let x = 0; x < 8; x++) out[y * 8 + x] = l;
    }
    return;
  }
  if (mode === CHROMA_PLANE) {
    let iH = 0;
    let iV = 0;
    for (let i = 0; i < 4; i++) {
      const topLeftH = i === 3 ? ref.topLeft : ref.top[2 - i];
      iH += (i + 1) * (ref.top[4 + i] - topLeftH);
      const topLeftV = i === 3 ? ref.topLeft : ref.left[2 - i];
      iV += (i + 1) * (ref.left[4 + i] - topLeftV);
    }
    const a = 16 * (ref.top[7] + ref.left[7]);
    const b = (34 * iH + 32) >> 6;
    const c = (34 * iV + 32) >> 6;
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        out[y * 8 + x] = clampPixel((a + b * (x - 3) + c * (y - 3) + 16) >> 5);
      }
    }
    return;
  }
  for (let by = 0; by < 8; by += 4) {
    for (let bx = 0; bx < 8; bx += 4) {
      const dc = chromaDcSubblock(ref, bx >> 2, by >> 2);
      for (let y = 0; y < 4; y++) {
        for (let x = 0; x < 4; x++) out[(by + y) * 8 + bx + x] = dc;
      }
    }
  }
}

export interface MotionVector {
  x: number;
  y: number;
}

export interface MvNeighbourhood {
  mbWidth: number;
  /** Final MVs of already-coded macroblocks, indexed mbY * mbWidth + mbX. */
  mvs: Int32Array;
  mbX: number;
  mbY: number;
}

function median3(a: number, b: number, c: number): number {
  if (a > b) {
    if (b > c) return b;
    return a > c ? c : a;
  }
  if (a > c) return a;
  return b > c ? c : b;
}

/**
 * H.264 16x16 median motion vector predictor (clause 8.4.1.3.1) for a single
 * reference frame. Writes into `out` as [x, y].
 */
export function predictMotionVector(n: MvNeighbourhood, out: Int32Array | number[]): void {
  const { mbWidth, mbX, mbY, mvs } = n;
  const idx = (x: number, y: number) => (y * mbWidth + x) * 2;
  const aAvail = mbX > 0;
  const bAvail = mbY > 0;
  let cAvail = false;
  let cIndex = -1;
  if (mbY > 0 && mbX < mbWidth - 1) {
    cAvail = true;
    cIndex = idx(mbX + 1, mbY - 1);
  } else if (mbY > 0 && mbX > 0) {
    cAvail = true;
    cIndex = idx(mbX - 1, mbY - 1);
  }
  const ax = aAvail ? mvs[idx(mbX - 1, mbY)] : 0;
  const ay = aAvail ? mvs[idx(mbX - 1, mbY) + 1] : 0;
  const bx = bAvail ? mvs[idx(mbX, mbY - 1)] : 0;
  const by = bAvail ? mvs[idx(mbX, mbY - 1) + 1] : 0;
  const cx = cAvail ? mvs[cIndex] : 0;
  const cy = cAvail ? mvs[cIndex + 1] : 0;
  const matches = (aAvail ? 1 : 0) + (bAvail ? 1 : 0) + (cAvail ? 1 : 0);
  if (matches > 1) {
    out[0] = median3(ax, bx, cx);
    out[1] = median3(ay, by, cy);
  } else if (matches === 1) {
    if (aAvail) {
      out[0] = ax;
      out[1] = ay;
    } else if (bAvail) {
      out[0] = bx;
      out[1] = by;
    } else {
      out[0] = cx;
      out[1] = cy;
    }
  } else {
    out[0] = 0;
    out[1] = 0;
  }
}

/** Copy a luma/chroma block from the reference plane using integer motion. */
export function copyMotionBlock(
  ref: Uint8Array,
  refWidth: number,
  refHeight: number,
  srcX: number,
  srcY: number,
  blockWidth: number,
  blockHeight: number,
  out: Uint8Array,
  outStride: number,
  outOffset: number,
): void {
  for (let y = 0; y < blockHeight; y++) {
    let sy = srcY + y;
    if (sy < 0) sy = 0;
    else if (sy >= refHeight) sy = refHeight - 1;
    const row = sy * refWidth;
    const outRow = outOffset + y * outStride;
    for (let x = 0; x < blockWidth; x++) {
      let sx = srcX + x;
      if (sx < 0) sx = 0;
      else if (sx >= refWidth) sx = refWidth - 1;
      out[outRow + x] = ref[row + sx];
    }
  }
}
