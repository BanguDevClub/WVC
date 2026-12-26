/**
 * CPU reference encoder. Implements the same algorithm as the WebGPU path so
 * both backends produce bit-identical Annex B chunks.
 */

import { encodeFrameChunk } from "../entropy.ts";
import { codedDimensions, padFrame } from "../frame.ts";
import {
  allowedChromaModes,
  allowedLumaModes,
  BLOCK_COL,
  BLOCK_ROW,
  createIntraReference,
  predictChroma,
  predictIntra16,
  type IntraReference,
} from "../prediction.ts";
import {
  loadChromaReference,
  loadLumaReference,
  reconstructInterMb,
  reconstructIntraMb,
} from "../reconstruct.ts";
import {
  chromaQp,
  coeffClass,
  forwardTransform4x4,
  hadamard2x2,
  hadamard4x4,
  quantizeChromaDc,
  quantizeLumaDc,
  QUANT_MF,
} from "../transform.ts";
import {
  CHROMA_U_LEVEL_OFFSET,
  CHROMA_V_LEVEL_OFFSET,
  createYuvFrame,
  LEVELS_PER_MB,
  LUMA_DC_LEVEL_OFFSET,
  MB_TYPE_INTER16,
  MB_TYPE_INTRA16,
  META_CBP,
  META_CHROMA_MODE,
  META_MV_X,
  META_MV_Y,
  META_PRED_MODE,
  META_QP,
  META_STRIDE,
  META_TYPE,
  validateFrame,
  type EncodedFrame,
  type EncoderOptions,
  type YuvFrame,
} from "../types.ts";

function quantOne(value: number, qp: number, cls: number): number {
  const qpPer = Math.floor(qp / 6);
  const qbits = 15 + qpPer;
  const mf = QUANT_MF[qp % 6][cls];
  const z = (Math.abs(value) * mf + (1 << (qbits - 1))) >> qbits;
  const clamped = Math.min(z, 2000);
  return value < 0 ? -clamped : clamped;
}

function sadLuma(
  src: Uint8Array,
  ref: Uint8Array,
  stride: number,
  x0: number,
  y0: number,
  mvX: number,
  mvY: number,
): number {
  let sad = 0;
  for (let y = 0; y < 16; y++) {
    const sRow = (y0 + y) * stride + x0;
    const rRow = (y0 + y + mvY) * stride + x0 + mvX;
    for (let x = 0; x < 16; x++) {
      const d = src[sRow + x] - ref[rRow + x];
      sad += d < 0 ? -d : d;
    }
  }
  return sad;
}

export class CpuEncoder {
  readonly width: number;
  readonly height: number;
  readonly codedWidth: number;
  readonly codedHeight: number;
  readonly mbWidth: number;
  readonly mbHeight: number;
  readonly mbCount: number;
  readonly qp: number;
  readonly gopSize: number;
  readonly searchRadius: number;

  private readonly levels: Int32Array;
  private readonly meta: Int32Array;
  private reference: YuvFrame | null = null;
  private frameIndex = 0;

  // Scratch buffers reused across macroblocks.
  private readonly lref = createIntraReference(16);
  private readonly uref = createIntraReference(8);
  private readonly vref = createIntraReference(8);
  private readonly predLuma = new Int32Array(256);
  private readonly predU = new Int32Array(64);
  private readonly predV = new Int32Array(64);
  private readonly residualY = new Int32Array(256);
  private readonly residualU = new Int32Array(64);
  private readonly residualV = new Int32Array(64);
  private readonly blockRes = new Int32Array(16);
  private readonly blockW = new Int32Array(16);
  private readonly blockLevels = new Int32Array(16);
  private readonly dcUnquant = new Int32Array(16);
  private readonly dcHad = new Int32Array(16);
  private readonly dcLevels = new Int32Array(16);
  private readonly dcUnquantC = new Int32Array(8);
  private readonly dcHadC = new Int32Array(4);
  private readonly dcLevelsC = new Int32Array(4);

  constructor(options: EncoderOptions) {
    const { width, height } = options;
    if (width <= 0 || height <= 0 || width % 2 !== 0 || height % 2 !== 0) {
      throw new Error("Encoder requires positive even dimensions");
    }
    const searchRadius = options.searchRadius ?? 8;
    if (searchRadius < 0 || searchRadius % 2 !== 0) {
      throw new Error("searchRadius must be a non-negative even integer");
    }
    const dims = codedDimensions(width, height);
    this.width = width;
    this.height = height;
    this.codedWidth = dims.codedWidth;
    this.codedHeight = dims.codedHeight;
    this.mbWidth = dims.codedWidth >> 4;
    this.mbHeight = dims.codedHeight >> 4;
    this.mbCount = this.mbWidth * this.mbHeight;
    this.qp = options.qp ?? 26;
    if (!Number.isInteger(this.qp) || this.qp < 0 || this.qp > 51) {
      throw new Error("qp must be an integer in [0, 51]");
    }
    this.gopSize = options.gopSize ?? 30;
    if (!Number.isInteger(this.gopSize) || this.gopSize < 1) {
      throw new Error("gopSize must be a positive integer");
    }
    this.searchRadius = searchRadius;
    this.levels = new Int32Array(this.mbCount * LEVELS_PER_MB);
    this.meta = new Int32Array(this.mbCount * META_STRIDE);
  }

  encode(frame: YuvFrame): EncodedFrame {
    validateFrame(frame);
    if (frame.width !== this.width || frame.height !== this.height) {
      throw new Error(
        `Frame is ${frame.width}x${frame.height}, encoder expects ${this.width}x${this.height}`,
      );
    }
    const source = padFrame(frame);
    const rec = createYuvFrame(this.codedWidth, this.codedHeight);
    this.levels.fill(0);
    this.meta.fill(0);
    const isKeyframe = this.frameIndex % this.gopSize === 0;
    if (isKeyframe) {
      this.encodeIntraFrame(source, rec);
    } else {
      if (!this.reference) throw new Error("P frame requested before a reference exists");
      this.encodeInterFrame(source, this.reference, rec);
    }
    const { chunk } = encodeFrameChunk(this.levels, this.meta, {
      width: this.width,
      height: this.height,
      codedWidth: this.codedWidth,
      codedHeight: this.codedHeight,
      mbWidth: this.mbWidth,
      mbHeight: this.mbHeight,
      qp: this.qp,
      gopSize: this.gopSize,
      frameIndex: this.frameIndex,
    });
    this.reference = rec;
    const out: EncodedFrame = {
      data: chunk,
      isKeyframe,
      frameIndex: this.frameIndex,
      byteLength: chunk.length,
    };
    this.frameIndex++;
    return out;
  }

  /** Synchronous batch helper mirroring the GPU backend's encodeBatch API. */
  encodeBatch(frames: YuvFrame[]): EncodedFrame[] {
    return frames.map((frame) => this.encode(frame));
  }

  private encodeIntraFrame(source: YuvFrame, rec: YuvFrame): void {
    const allowed = [false, false, false, false];
    for (let mb = 0; mb < this.mbCount; mb++) {
      const mbx = mb % this.mbWidth;
      const mby = (mb / this.mbWidth) | 0;
      const x0 = mbx * 16;
      const y0 = mby * 16;
      const xc = mbx * 8;
      const yc = mby * 8;
      const base = mb * LEVELS_PER_MB;
      const metaBase = mb * META_STRIDE;

      // --- Luma intra mode decision (SSE over allowed Intra_16x16 modes) ---
      loadLumaReference(rec, mbx, mby, this.lref);
      allowedLumaModes(this.lref.topAvail, this.lref.leftAvail, allowed);
      let bestLumaMode = 2;
      let bestLumaSse = Number.POSITIVE_INFINITY;
      for (let mode = 0; mode < 4; mode++) {
        if (!allowed[mode]) continue;
        predictIntra16(mode, this.lref, this.predLuma);
        let sse = 0;
        for (let py = 0; py < 16; py++) {
          const srcRow = (y0 + py) * this.codedWidth + x0;
          const o = py * 16;
          for (let px = 0; px < 16; px++) {
            const d = source.y[srcRow + px] - this.predLuma[o + px];
            sse += d * d;
          }
        }
        if (sse < bestLumaSse) {
          bestLumaSse = sse;
          bestLumaMode = mode;
        }
      }
      predictIntra16(bestLumaMode, this.lref, this.predLuma);
      for (let py = 0; py < 16; py++) {
        const srcRow = (y0 + py) * this.codedWidth + x0;
        const o = py * 16;
        for (let px = 0; px < 16; px++) {
          this.residualY[o + px] = source.y[srcRow + px] - this.predLuma[o + px];
        }
      }

      // --- Chroma intra mode decision (joint SSE U+V) ---
      loadChromaReference(rec, "u", mbx, mby, this.uref);
      loadChromaReference(rec, "v", mbx, mby, this.vref);
      allowedChromaModes(this.uref.topAvail, this.uref.leftAvail, allowed);
      let bestChromaMode = 0;
      let bestChromaSse = Number.POSITIVE_INFINITY;
      for (let mode = 0; mode < 4; mode++) {
        if (!allowed[mode]) continue;
        predictChroma(mode, this.uref, this.predU);
        predictChroma(mode, this.vref, this.predV);
        let sse = 0;
        for (let py = 0; py < 8; py++) {
          const srcRow = (yc + py) * (this.codedWidth >> 1) + xc;
          const o = py * 8;
          for (let px = 0; px < 8; px++) {
            let d = source.u[srcRow + px] - this.predU[o + px];
            sse += d * d;
            d = source.v[srcRow + px] - this.predV[o + px];
            sse += d * d;
          }
        }
        if (sse < bestChromaSse) {
          bestChromaSse = sse;
          bestChromaMode = mode;
        }
      }
      predictChroma(bestChromaMode, this.uref, this.predU);
      predictChroma(bestChromaMode, this.vref, this.predV);
      const cw = this.codedWidth >> 1;
      for (let py = 0; py < 8; py++) {
        const srcRow = (yc + py) * cw + xc;
        const o = py * 8;
        for (let px = 0; px < 8; px++) {
          this.residualU[o + px] = source.u[srcRow + px] - this.predU[o + px];
          this.residualV[o + px] = source.v[srcRow + px] - this.predV[o + px];
        }
      }

      // --- Quantize Intra16x16 luma: DC goes through 4x4 Hadamard ---
      let anyAc = false;
      for (let b = 0; b < 16; b++) {
        const bx = BLOCK_COL[b] * 4;
        const by = BLOCK_ROW[b] * 4;
        for (let py = 0; py < 4; py++) {
          for (let px = 0; px < 4; px++) {
            this.blockRes[py * 4 + px] = this.residualY[(by + py) * 16 + bx + px];
          }
        }
        forwardTransform4x4(this.blockRes, this.blockW);
        this.dcUnquant[BLOCK_ROW[b] * 4 + BLOCK_COL[b]] = this.blockW[0];
        this.blockLevels[0] = 0;
        for (let k = 1; k < 16; k++) {
          const z = quantOne(this.blockW[k], this.qp, coeffClass(k));
          this.blockLevels[k] = z;
          if (z !== 0) anyAc = true;
        }
        const off = base + b * 16;
        for (let k = 1; k < 16; k++) this.levels[off + k] = this.blockLevels[k];
        this.levels[off] = 0;
      }
      hadamard4x4(this.dcUnquant, this.dcHad);
      quantizeLumaDc(this.dcHad, this.qp, this.dcLevels);
      for (let k = 0; k < 16; k++) {
        this.levels[base + LUMA_DC_LEVEL_OFFSET + k] = this.dcLevels[k];
      }

      // --- Quantize chroma: 2x2 DC Hadamard + 4x4 AC per component ---
      const qpc = chromaQp(this.qp);
      let chromaDcAny = false;
      let chromaAcAny = false;
      for (let comp = 0; comp < 2; comp++) {
        const resPlane = comp === 0 ? this.residualU : this.residualV;
        const off = base + (comp === 0 ? CHROMA_U_LEVEL_OFFSET : CHROMA_V_LEVEL_OFFSET);
        for (let blk = 0; blk < 4; blk++) {
          const bx = (blk & 1) * 4;
          const by = (blk >> 1) * 4;
          for (let py = 0; py < 4; py++) {
            for (let px = 0; px < 4; px++) {
              this.blockRes[py * 4 + px] = resPlane[(by + py) * 8 + bx + px];
            }
          }
          forwardTransform4x4(this.blockRes, this.blockW);
          this.dcUnquantC[comp * 4 + blk] = this.blockW[0];
          this.blockLevels[0] = 0;
          for (let k = 1; k < 16; k++) {
            const z = quantOne(this.blockW[k], qpc, coeffClass(k));
            this.blockLevels[k] = z;
            this.levels[off + blk * 16 + k] = z;
            if (z !== 0) chromaAcAny = true;
          }
          this.levels[off + blk * 16] = 0;
        }
        const had = hadamard2x2(
          this.dcUnquantC[comp * 4],
          this.dcUnquantC[comp * 4 + 1],
          this.dcUnquantC[comp * 4 + 2],
          this.dcUnquantC[comp * 4 + 3],
        );
        this.dcHadC[0] = had[0];
        this.dcHadC[1] = had[1];
        this.dcHadC[2] = had[2];
        this.dcHadC[3] = had[3];
        quantizeChromaDc(this.dcHadC, qpc, this.dcLevelsC);
        for (let blk = 0; blk < 4; blk++) {
          const z = this.dcLevelsC[blk];
          this.levels[off + blk * 16] = z;
          if (z !== 0) chromaDcAny = true;
        }
      }

      const cbpLuma = anyAc ? 15 : 0;
      const cbpChroma = chromaAcAny ? 2 : chromaDcAny ? 1 : 0;
      const cbp = cbpLuma | (cbpChroma << 4);
      this.meta[metaBase + META_TYPE] = MB_TYPE_INTRA16;
      this.meta[metaBase + META_PRED_MODE] = bestLumaMode;
      this.meta[metaBase + META_CHROMA_MODE] = bestChromaMode;
      this.meta[metaBase + META_CBP] = cbp;
      this.meta[metaBase + META_QP] = this.qp;

      reconstructIntraMb(
        rec,
        this.levels,
        mb,
        mbx,
        mby,
        bestLumaMode,
        bestChromaMode,
        cbp,
        this.qp,
      );
    }
  }

  private encodeInterFrame(source: YuvFrame, ref: YuvFrame, rec: YuvFrame): void {
    const radius = this.searchRadius;
    const qpc = chromaQp(this.qp);
    const cw = this.codedWidth >> 1;

    for (let mb = 0; mb < this.mbCount; mb++) {
      const mbx = mb % this.mbWidth;
      const mby = (mb / this.mbWidth) | 0;
      const x0 = mbx * 16;
      const y0 = mby * 16;
      const xc = mbx * 8;
      const yc = mby * 8;
      const base = mb * LEVELS_PER_MB;

      // Two-stage even-pixel search:
      //   1) 4-pixel coarse grid with an 8x8 subsampled SAD
      //   2) 3x3 refinement at 2-pixel spacing with full 16x16 SAD
      // The kernel in gpu/wgsl/encode-wgsl.ts follows the exact same order and
      // tie-breaking, keeping GPU and CPU bitstreams identical.
      const coarseRadius = Math.floor(radius / 4) * 4;
      const coarseSide = coarseRadius / 2 + 1;
      let bestSubSad = Number.POSITIVE_INFINITY;
      let coarseDx = 0;
      let coarseDy = 0;
      for (let ci = 0; ci < coarseSide * coarseSide; ci++) {
        const cx = ci % coarseSide;
        const cy = (ci / coarseSide) | 0;
        const dx = cx * 4 - coarseRadius;
        const dy = cy * 4 - coarseRadius;
        if (x0 + dx < 0 || y0 + dy < 0) continue;
        if (x0 + dx + 16 > this.codedWidth || y0 + dy + 16 > this.codedHeight) continue;
        let sad = 0;
        for (let py = 0; py < 16; py += 2) {
          const sRow = (y0 + py) * this.codedWidth + x0;
          const rRow = (y0 + py + dy) * this.codedWidth + x0 + dx;
          for (let px = 0; px < 16; px += 2) {
            const diff = source.y[sRow + px] - ref.y[rRow + px];
            sad += diff < 0 ? -diff : diff;
          }
        }
        if (sad < bestSubSad) {
          bestSubSad = sad;
          coarseDx = dx;
          coarseDy = dy;
        }
      }
      let bestSad = Number.POSITIVE_INFINITY;
      let bestDx = coarseDx;
      let bestDy = coarseDy;
      for (let ri = 0; ri < 9; ri++) {
        const dx = coarseDx + ((ri % 3) - 1) * 2;
        const dy = coarseDy + (((ri / 3) | 0) - 1) * 2;
        if (dx < -radius || dx > radius || dy < -radius || dy > radius) continue;
        if (x0 + dx < 0 || y0 + dy < 0) continue;
        if (x0 + dx + 16 > this.codedWidth || y0 + dy + 16 > this.codedHeight) continue;
        const sad = sadLuma(source.y, ref.y, this.codedWidth, x0, y0, dx, dy);
        if (sad < bestSad) {
          bestSad = sad;
          bestDx = dx;
          bestDy = dy;
        }
      }
      const mvX = bestDx * 4;
      const mvY = bestDy * 4;

      // Luma residual: 16 4x4 blocks, each quantized with the inter 4x4 path.
      let cbpLuma = 0;
      for (let b = 0; b < 16; b++) {
        const bx = BLOCK_COL[b] * 4;
        const by = BLOCK_ROW[b] * 4;
        for (let py = 0; py < 4; py++) {
          for (let px = 0; px < 4; px++) {
            const sx = x0 + bx + px;
            const sy = y0 + by + py;
            const src = source.y[sy * this.codedWidth + sx];
            const pred = ref.y[(sy + bestDy) * this.codedWidth + sx + bestDx];
            this.blockRes[py * 4 + px] = src - pred;
          }
        }
        forwardTransform4x4(this.blockRes, this.blockW);
        let any = false;
        for (let k = 0; k < 16; k++) {
          const z = quantOne(this.blockW[k], this.qp, coeffClass(k));
          this.blockLevels[k] = z;
          this.levels[base + b * 16 + k] = z;
          if (z !== 0) any = true;
        }
        if (any) cbpLuma |= 1 << (b >> 2);
      }

      // Chroma residual: 2x2 DC Hadamard + AC blocks.
      let chromaDcAny = false;
      let chromaAcAny = false;
      const cmvX = bestDx >> 1;
      const cmvY = bestDy >> 1;
      for (let comp = 0; comp < 2; comp++) {
        const srcPlane = comp === 0 ? source.u : source.v;
        const refPlane = comp === 0 ? ref.u : ref.v;
        const off = base + (comp === 0 ? CHROMA_U_LEVEL_OFFSET : CHROMA_V_LEVEL_OFFSET);
        for (let blk = 0; blk < 4; blk++) {
          const bx = (blk & 1) * 4;
          const by = (blk >> 1) * 4;
          for (let py = 0; py < 4; py++) {
            for (let px = 0; px < 4; px++) {
              const sx = xc + bx + px;
              const sy = yc + by + py;
              const src = srcPlane[sy * cw + sx];
              const pred = refPlane[(sy + cmvY) * cw + sx + cmvX];
              this.blockRes[py * 4 + px] = src - pred;
            }
          }
          forwardTransform4x4(this.blockRes, this.blockW);
          this.dcUnquantC[comp * 4 + blk] = this.blockW[0];
          for (let k = 1; k < 16; k++) {
            const z = quantOne(this.blockW[k], qpc, coeffClass(k));
            this.levels[off + blk * 16 + k] = z;
            if (z !== 0) chromaAcAny = true;
          }
          this.levels[off + blk * 16] = 0;
        }
        const had = hadamard2x2(
          this.dcUnquantC[comp * 4],
          this.dcUnquantC[comp * 4 + 1],
          this.dcUnquantC[comp * 4 + 2],
          this.dcUnquantC[comp * 4 + 3],
        );
        this.dcHadC[0] = had[0];
        this.dcHadC[1] = had[1];
        this.dcHadC[2] = had[2];
        this.dcHadC[3] = had[3];
        quantizeChromaDc(this.dcHadC, qpc, this.dcLevelsC);
        for (let blk = 0; blk < 4; blk++) {
          const z = this.dcLevelsC[blk];
          this.levels[off + blk * 16] = z;
          if (z !== 0) chromaDcAny = true;
        }
      }

      const cbpChroma = chromaAcAny ? 2 : chromaDcAny ? 1 : 0;
      const cbp = cbpLuma | (cbpChroma << 4);
      const metaBase = mb * META_STRIDE;
      this.meta[metaBase + META_TYPE] = MB_TYPE_INTER16;
      this.meta[metaBase + META_PRED_MODE] = 0;
      this.meta[metaBase + META_CHROMA_MODE] = 0;
      this.meta[metaBase + META_CBP] = cbp;
      this.meta[metaBase + META_MV_X] = mvX;
      this.meta[metaBase + META_MV_Y] = mvY;
      this.meta[metaBase + META_QP] = this.qp;

      reconstructInterMb(rec, ref, this.levels, mb, mbx, mby, mvX, mvY, cbp, this.qp);
    }
  }
}

export function createCpuEncoder(options: EncoderOptions): CpuEncoder {
  return new CpuEncoder(options);
}
