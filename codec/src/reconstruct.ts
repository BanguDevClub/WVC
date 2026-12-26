/**
 * CPU macroblock reconstruction shared by the CPU decoder and (for reference
 * frame generation) the CPU encoder. It mirrors the WGSL decoder passes:
 * inverse quantization, inverse transforms, intra/inter prediction, clipping.
 */

import {
  dequantize4x4,
  dequantizeChromaDc,
  dequantizeLumaDc,
  hadamard2x2,
  hadamard4x4,
  inverseTransform4x4,
  chromaQp,
  clampPixel,
} from "./transform.ts";
import {
  BLOCK_COL,
  BLOCK_INDEX_AT,
  BLOCK_ROW,
  createIntraReference,
  predictChroma,
  predictIntra16,
  type IntraReference,
} from "./prediction.ts";
import {
  CHROMA_U_LEVEL_OFFSET,
  CHROMA_V_LEVEL_OFFSET,
  LEVELS_PER_MB,
  LUMA_DC_LEVEL_OFFSET,
  type YuvFrame,
} from "./types.ts";

export function loadLumaReference(
  frame: YuvFrame,
  mbx: number,
  mby: number,
  ref: IntraReference,
): void {
  const w = frame.width;
  const x0 = mbx * 16;
  const y0 = mby * 16;
  ref.topAvail = mby > 0;
  ref.leftAvail = mbx > 0;
  if (ref.topAvail) {
    const row = (y0 - 1) * w + x0;
    for (let i = 0; i < 16; i++) ref.top[i] = frame.y[row + i];
  } else {
    ref.top.fill(0);
  }
  if (ref.leftAvail) {
    for (let i = 0; i < 16; i++) ref.left[i] = frame.y[(y0 + i) * w + x0 - 1];
  } else {
    ref.left.fill(0);
  }
  ref.topLeft = ref.topAvail && ref.leftAvail ? frame.y[(y0 - 1) * w + x0 - 1] : 0;
}

export function loadChromaReference(
  frame: YuvFrame,
  plane: "u" | "v",
  mbx: number,
  mby: number,
  ref: IntraReference,
): void {
  const cw = frame.width >> 1;
  const src = plane === "u" ? frame.u : frame.v;
  const x0 = mbx * 8;
  const y0 = mby * 8;
  ref.topAvail = mby > 0;
  ref.leftAvail = mbx > 0;
  if (ref.topAvail) {
    const row = (y0 - 1) * cw + x0;
    for (let i = 0; i < 8; i++) ref.top[i] = src[row + i];
  } else {
    ref.top.fill(0);
  }
  if (ref.leftAvail) {
    for (let i = 0; i < 8; i++) ref.left[i] = src[(y0 + i) * cw + x0 - 1];
  } else {
    ref.left.fill(0);
  }
  ref.topLeft = ref.topAvail && ref.leftAvail ? src[(y0 - 1) * cw + x0 - 1] : 0;
}

function sampleClamped(plane: Uint8Array, w: number, h: number, x: number, y: number): number {
  const sx = x < 0 ? 0 : x >= w ? w - 1 : x;
  const sy = y < 0 ? 0 : y >= h ? h - 1 : y;
  return plane[sy * w + sx];
}

/**
 * Reconstruct one Intra_16x16 macroblock (luma DC/AC + chroma DC/AC) and
 * write the result into `rec`. Neighbour samples must already be valid.
 */
export function reconstructIntraMb(
  rec: YuvFrame,
  levels: Int32Array,
  mb: number,
  mbx: number,
  mby: number,
  predMode: number,
  chromaMode: number,
  cbp: number,
  qp: number,
): void {
  const base = mb * LEVELS_PER_MB;
  const qpc = chromaQp(qp);
  const w = rec.width;
  const cw = w >> 1;
  const x0 = mbx * 16;
  const y0 = mby * 16;
  const xc = mbx * 8;
  const yc = mby * 8;
  const lumaCbp = cbp & 15;
  const chromaCbp = (cbp >> 4) & 3;

  const lref = createIntraReference(16);
  loadLumaReference(rec, mbx, mby, lref);
  const pred = new Int32Array(256);
  predictIntra16(predMode, lref, pred);

  // Intra16x16 luma DC: inverse quantize, inverse Hadamard, map to blocks.
  const dcLevels = new Int32Array(16);
  for (let k = 0; k < 16; k++) dcLevels[k] = levels[base + LUMA_DC_LEVEL_OFFSET + k];
  const dcDequant = new Int32Array(16);
  dequantizeLumaDc(dcLevels, qp, dcDequant);
  const dcRecon = new Int32Array(16);
  hadamard4x4(dcDequant, dcRecon);

  const coeff = new Int32Array(16);
  const res = new Int32Array(16);
  for (let b = 0; b < 16; b++) {
    coeff.fill(0);
    coeff[0] = dcRecon[BLOCK_ROW[b] * 4 + BLOCK_COL[b]];
    if (lumaCbp !== 0) {
      const off = base + b * 16;
      for (let k = 1; k < 16; k++) coeff[k] = levels[off + k];
      const acDequant = new Int32Array(16);
      dequantize4x4(coeff, qp, acDequant);
      acDequant[0] = coeff[0];
      inverseTransform4x4(acDequant, res);
    } else {
      inverseTransform4x4(coeff, res);
    }
    const bx = BLOCK_COL[b] * 4;
    const by = BLOCK_ROW[b] * 4;
    for (let py = 0; py < 4; py++) {
      for (let px = 0; px < 4; px++) {
        const o = (by + py) * 16 + bx + px;
        rec.y[(y0 + by + py) * w + x0 + bx + px] = clampPixel(pred[o] + res[py * 4 + px]);
      }
    }
  }

  // Chroma (4:2:0): 2x2 DC Hadamard per component, then 4x4 AC blocks.
  const cref: IntraReference = createIntraReference(8);
  const cpred = new Int32Array(64);
  const dc4 = new Int32Array(4);
  const dc4deq = new Int32Array(4);
  const dc4recon = new Int32Array(4);
  for (let comp = 0; comp < 2; comp++) {
    const plane = comp === 0 ? "u" : "v";
    loadChromaReference(rec, plane, mbx, mby, cref);
    predictChroma(chromaMode, cref, cpred);
    const dst = comp === 0 ? rec.u : rec.v;
    const off = base + (comp === 0 ? CHROMA_U_LEVEL_OFFSET : CHROMA_V_LEVEL_OFFSET);
    if (chromaCbp !== 0) {
      for (let blk = 0; blk < 4; blk++) dc4[blk] = levels[off + blk * 16];
      dequantizeChromaDc(dc4, qpc, dc4deq);
      const recon = hadamard2x2(dc4deq[0], dc4deq[1], dc4deq[2], dc4deq[3]);
      for (let k = 0; k < 4; k++) dc4recon[k] = recon[k];
    } else {
      dc4recon.fill(0);
    }
    for (let blk = 0; blk < 4; blk++) {
      coeff.fill(0);
      coeff[0] = dc4recon[blk];
      if (chromaCbp === 2) {
        for (let k = 1; k < 16; k++) coeff[k] = levels[off + blk * 16 + k];
        dequantize4x4(coeff, qpc, res);
        // dequantize4x4 overwrote DC with the DC *level* scaling, which is
        // wrong for chroma DC (already reconstructed above). Restore it.
        res[0] = coeff[0];
        inverseTransform4x4(res, res);
      } else {
        inverseTransform4x4(coeff, res);
      }
      const bx = (blk & 1) * 4;
      const by = (blk >> 1) * 4;
      for (let py = 0; py < 4; py++) {
        for (let px = 0; px < 4; px++) {
          const o = (by + py) * 8 + bx + px;
          dst[(yc + by + py) * cw + xc + bx + px] = clampPixel(cpred[o] + res[py * 4 + px]);
        }
      }
    }
  }
}

/**
 * Reconstruct a P_L0_16x16 macroblock from the reference frame and write the
 * output into `rec`. H.264 stores luma MVs in quarter-pel units; WVC's encoder
 * only emits multiples of 8, so both luma (mv >> 2) and chroma (mv >> 3)
 * displacements are integers and no interpolation filter is needed.
 */
export function reconstructInterMb(
  rec: YuvFrame,
  ref: YuvFrame,
  levels: Int32Array,
  mb: number,
  mbx: number,
  mby: number,
  mvX: number,
  mvY: number,
  cbp: number,
  qp: number,
): void {
  const base = mb * LEVELS_PER_MB;
  const qpc = chromaQp(qp);
  const w = rec.width;
  const h = rec.height;
  const cw = w >> 1;
  const ch = h >> 1;
  const x0 = mbx * 16;
  const y0 = mby * 16;
  const xc = mbx * 8;
  const yc = mby * 8;
  const lumaCbp = cbp & 15;
  const chromaCbp = (cbp >> 4) & 3;
  const dx = mvX >> 2;
  const dy = mvY >> 2;
  const coeff = new Int32Array(16);
  const res = new Int32Array(16);

  for (let group = 0; group < 4; group++) {
    for (let sub = 0; sub < 4; sub++) {
      const b = group * 4 + sub;
      const bx = BLOCK_COL[b] * 4;
      const by = BLOCK_ROW[b] * 4;
      if ((lumaCbp & (1 << group)) !== 0) {
        for (let k = 0; k < 16; k++) coeff[k] = levels[base + b * 16 + k];
        dequantize4x4(coeff, qp, res);
        inverseTransform4x4(res, res);
        for (let py = 0; py < 4; py++) {
          for (let px = 0; px < 4; px++) {
            const pred = sampleClamped(ref.y, w, h, x0 + bx + px + dx, y0 + by + py + dy);
            rec.y[(y0 + by + py) * w + x0 + bx + px] = clampPixel(pred + res[py * 4 + px]);
          }
        }
      } else {
        for (let py = 0; py < 4; py++) {
          for (let px = 0; px < 4; px++) {
            rec.y[(y0 + by + py) * w + x0 + bx + px] = sampleClamped(
              ref.y,
              w,
              h,
              x0 + bx + px + dx,
              y0 + by + py + dy,
            );
          }
        }
      }
    }
  }

  for (let comp = 0; comp < 2; comp++) {
    const refPlane = comp === 0 ? ref.u : ref.v;
    const dst = comp === 0 ? rec.u : rec.v;
    const off = base + (comp === 0 ? CHROMA_U_LEVEL_OFFSET : CHROMA_V_LEVEL_OFFSET);
    const cmvX = mvX >> 3;
    const cmvY = mvY >> 3;
    if (chromaCbp === 0) {
      for (let py = 0; py < 8; py++) {
        for (let px = 0; px < 8; px++) {
          dst[(yc + py) * cw + xc + px] = sampleClamped(
            refPlane,
            cw,
            ch,
            xc + px + cmvX,
            yc + py + cmvY,
          );
        }
      }
      continue;
    }
    const zdc = new Int32Array(4);
    for (let blk = 0; blk < 4; blk++) zdc[blk] = levels[off + blk * 16];
    const dcDeq = new Int32Array(4);
    dequantizeChromaDc(zdc, qpc, dcDeq);
    const dcRecon = hadamard2x2(dcDeq[0], dcDeq[1], dcDeq[2], dcDeq[3]);
    for (let blk = 0; blk < 4; blk++) {
      coeff.fill(0);
      coeff[0] = dcRecon[blk];
      if (chromaCbp === 2) {
        for (let k = 1; k < 16; k++) coeff[k] = levels[off + blk * 16 + k];
        dequantize4x4(coeff, qpc, res);
        res[0] = coeff[0];
        inverseTransform4x4(res, res);
      } else {
        inverseTransform4x4(coeff, res);
      }
      const bx = (blk & 1) * 4;
      const by = (blk >> 1) * 4;
      for (let py = 0; py < 4; py++) {
        for (let px = 0; px < 4; px++) {
          const pred = sampleClamped(refPlane, cw, ch, xc + bx + px + cmvX, yc + by + py + cmvY);
          dst[(yc + by + py) * cw + xc + bx + px] = clampPixel(pred + res[py * 4 + px]);
        }
      }
    }
  }
}

/** Helper for tests: map a raster DC-block position to a luma block index. */
export function lumaBlockAt(row: number, col: number): number {
  return BLOCK_INDEX_AT[row][col];
}
