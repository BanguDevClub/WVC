/**
 * H.264 Baseline subset parser: slice header, macroblock layer and CAVLC
 * residual decoding. It produces the same coefficient/metadata buffers the GPU
 * encoder writes, so reconstruction can run on either CPU or WebGPU.
 */

import { combineNC, readResidualBlock, ZIGZAG_SCAN } from "./cavlc.ts";
import { BitReader, NAL_IDR, type NalUnit, type PpsInfo, type SpsInfo } from "./format.ts";
import { BLOCK_COL, BLOCK_INDEX_AT, BLOCK_ROW, predictMotionVector } from "./prediction.ts";
import {
  CHROMA_U_LEVEL_OFFSET,
  CHROMA_V_LEVEL_OFFSET,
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
} from "./types.ts";

/** Table 9-4: codeNum 0..47 -> inter coded_block_pattern. */
const CBP_INTER_BY_CODE = [
  0, 16, 1, 2, 4, 8, 32, 3, 5, 10, 12, 15, 47, 7, 11, 13, 14, 6, 9, 31, 35, 37, 42, 44, 33, 34, 36,
  40, 39, 43, 45, 46, 17, 18, 20, 24, 19, 21, 26, 28, 23, 27, 29, 30, 22, 25, 38, 41,
];

export interface ParsedSlice {
  isKeyframe: boolean;
  sliceType: "I" | "P";
  sliceQp: number;
  frameNum: number;
  pocLsb: number;
  levels: Int32Array;
  meta: Int32Array;
}

function nCLuma(
  lumaNnz: Uint8Array,
  mb: number,
  mbx: number,
  mby: number,
  mbW: number,
  block: number,
): number {
  const r = BLOCK_ROW[block];
  const c = BLOCK_COL[block];
  let nA = -1;
  let nB = -1;
  const cur = mb * 16;
  if (c > 0) nA = lumaNnz[cur + BLOCK_INDEX_AT[r][c - 1]];
  else if (mbx > 0) nA = lumaNnz[(mb - 1) * 16 + BLOCK_INDEX_AT[r][3]];
  if (r > 0) nB = lumaNnz[cur + BLOCK_INDEX_AT[r - 1][c]];
  else if (mby > 0) nB = lumaNnz[(mb - mbW) * 16 + BLOCK_INDEX_AT[3][c]];
  return combineNC(nA, nB);
}

function nCChroma(
  chromaNnz: Uint8Array,
  mb: number,
  mbx: number,
  mby: number,
  mbW: number,
  comp: number,
  block: number,
): number {
  const r = block >> 1;
  const c = block & 1;
  const cur = mb * 8 + comp * 4;
  let nA = -1;
  let nB = -1;
  if (c > 0) nA = chromaNnz[cur + r * 2 + (c - 1)];
  else if (mbx > 0) nA = chromaNnz[(mb - 1) * 8 + comp * 4 + r * 2 + 1];
  if (r > 0) nB = chromaNnz[cur + (r - 1) * 2 + c];
  else if (mby > 0) nB = chromaNnz[(mb - mbW) * 8 + comp * 4 + 2 + c];
  return combineNC(nA, nB);
}

function parseIntraResidual(
  r: BitReader,
  levels: Int32Array,
  lumaNnz: Uint8Array,
  chromaNnz: Uint8Array,
  mb: number,
  mbx: number,
  mby: number,
  mbW: number,
  cbp: number,
): void {
  const base = mb * LEVELS_PER_MB;
  // Luma DC block
  let nA = -1;
  let nB = -1;
  if (mbx > 0) nA = lumaNnz[(mb - 1) * 16 + 5];
  if (mby > 0) nB = lumaNnz[(mb - mbW) * 16 + 10];
  const dc = readResidualBlock(r, 16, combineNC(nA, nB));
  for (let k = 0; k < 16; k++) {
    levels[base + LUMA_DC_LEVEL_OFFSET + ZIGZAG_SCAN[k]] = dc.coeffs[k];
  }
  if ((cbp & 15) !== 0) {
    for (let b = 0; b < 16; b++) {
      const nC = nCLuma(lumaNnz, mb, mbx, mby, mbW, b);
      const ac = readResidualBlock(r, 15, nC);
      for (let k = 0; k < 15; k++) {
        levels[base + b * 16 + ZIGZAG_SCAN[k + 1]] = ac.coeffs[k];
      }
      lumaNnz[mb * 16 + b] = ac.totalCoeff;
    }
  }
  const chromaCbp = (cbp >> 4) & 3;
  if (chromaCbp !== 0) {
    for (let comp = 0; comp < 2; comp++) {
      const off = base + (comp === 0 ? CHROMA_U_LEVEL_OFFSET : CHROMA_V_LEVEL_OFFSET);
      const dc4 = readResidualBlock(r, 4, -1, true);
      for (let blk = 0; blk < 4; blk++) levels[off + blk * 16] = dc4.coeffs[blk];
    }
    if (chromaCbp === 2) {
      for (let comp = 0; comp < 2; comp++) {
        const off = base + (comp === 0 ? CHROMA_U_LEVEL_OFFSET : CHROMA_V_LEVEL_OFFSET);
        for (let blk = 0; blk < 4; blk++) {
          const nC = nCChroma(chromaNnz, mb, mbx, mby, mbW, comp, blk);
          const ac = readResidualBlock(r, 15, nC);
          for (let k = 0; k < 15; k++) {
            levels[off + blk * 16 + ZIGZAG_SCAN[k + 1]] = ac.coeffs[k];
          }
          chromaNnz[mb * 8 + comp * 4 + blk] = ac.totalCoeff;
        }
      }
    }
  }
}

function parseInterResidual(
  r: BitReader,
  levels: Int32Array,
  lumaNnz: Uint8Array,
  chromaNnz: Uint8Array,
  mb: number,
  mbx: number,
  mby: number,
  mbW: number,
  cbp: number,
): void {
  const base = mb * LEVELS_PER_MB;
  if ((cbp & 15) !== 0) {
    for (let group = 0; group < 4; group++) {
      if ((cbp & (1 << group)) === 0) continue;
      for (let sub = 0; sub < 4; sub++) {
        const b = group * 4 + sub;
        const nC = nCLuma(lumaNnz, mb, mbx, mby, mbW, b);
        const block = readResidualBlock(r, 16, nC);
        for (let k = 0; k < 16; k++) {
          levels[base + b * 16 + ZIGZAG_SCAN[k]] = block.coeffs[k];
        }
        lumaNnz[mb * 16 + b] = block.totalCoeff;
      }
    }
  }
  const chromaCbp = (cbp >> 4) & 3;
  if (chromaCbp !== 0) {
    for (let comp = 0; comp < 2; comp++) {
      const off = base + (comp === 0 ? CHROMA_U_LEVEL_OFFSET : CHROMA_V_LEVEL_OFFSET);
      const dc4 = readResidualBlock(r, 4, -1, true);
      for (let blk = 0; blk < 4; blk++) levels[off + blk * 16] = dc4.coeffs[blk];
    }
    if (chromaCbp === 2) {
      for (let comp = 0; comp < 2; comp++) {
        const off = base + (comp === 0 ? CHROMA_U_LEVEL_OFFSET : CHROMA_V_LEVEL_OFFSET);
        for (let blk = 0; blk < 4; blk++) {
          const nC = nCChroma(chromaNnz, mb, mbx, mby, mbW, comp, blk);
          const ac = readResidualBlock(r, 15, nC);
          for (let k = 0; k < 15; k++) {
            levels[off + blk * 16 + ZIGZAG_SCAN[k + 1]] = ac.coeffs[k];
          }
          chromaNnz[mb * 8 + comp * 4 + blk] = ac.totalCoeff;
        }
      }
    }
  }
}

/** Parse a slice NAL unit into coefficient/metadata buffers using SPS/PPS. */
export function parseSliceNal(nal: NalUnit, sps: SpsInfo, pps: PpsInfo): ParsedSlice {
  if (nal.nalType !== 1 && nal.nalType !== NAL_IDR) {
    throw new Error(`parseSliceNal: NAL type ${nal.nalType} is not a coded slice`);
  }
  if (pps.entropyCodingModeFlag !== 0) {
    throw new Error("WVC decoder supports CAVLC only (CABAC streams are not supported)");
  }
  if (pps.weightedPredFlag !== 0 || pps.weightedBipredIdc !== 0) {
    throw new Error("Weighted prediction is not supported by WVC");
  }
  if (pps.constrainedIntraPredFlag !== 0) {
    throw new Error("constrained_intra_pred_flag=1 is not supported by WVC");
  }
  const isIdr = nal.nalType === NAL_IDR;
  const r = new BitReader(nal.rbsp);
  const firstMb = r.readUE();
  if (firstMb !== 0) throw new Error("WVC expects one slice per picture (first_mb_in_slice=0)");
  const sliceTypeCode = r.readUE();
  const sliceTypeMod = sliceTypeCode % 5;
  if (sliceTypeMod !== 0 && sliceTypeMod !== 2) {
    throw new Error(`Unsupported slice_type ${sliceTypeCode} (WVC supports I and P slices)`);
  }
  const sliceType: "I" | "P" = sliceTypeMod === 2 ? "I" : "P";
  const ppsId = r.readUE();
  if (ppsId !== pps.ppsId) throw new Error("Slice references an unknown PPS id");
  const frameNum = r.readBits(sps.log2MaxFrameNum);
  if (isIdr && sliceType !== "I") throw new Error("IDR NAL unit must carry an I slice");
  if (isIdr) {
    r.readUE(); // idr_pic_id
  }
  const pocLsb = r.readBits(sps.log2MaxPicOrderCntLsb);
  if (sliceType === "P") {
    if (r.readBit() !== 0) throw new Error("Multiple reference frames are not supported by WVC");
    if (r.readBit() !== 0) throw new Error("Reference picture list modification is not supported");
  }
  if (nal.nalRefIdc !== 0) {
    if (isIdr) {
      r.readBit(); // no_output_of_prior_pics_flag
      r.readBit(); // long_term_reference_flag
    } else if (r.readBit() !== 0) {
      throw new Error("Adaptive reference picture marking is not supported by WVC");
    }
  }
  const sliceQp = 26 + pps.picInitQpMinus26 + r.readSE();
  if (sliceQp < 0 || sliceQp > 51) throw new Error(`Slice QP ${sliceQp} out of range`);
  if (pps.deblockingFilterControlPresentFlag !== 0) {
    const disableDeblocking = r.readUE();
    if (disableDeblocking !== 1) {
      throw new Error("WVC streams require disable_deblocking_filter_idc=1");
    }
  } else {
    throw new Error("WVC streams require PPS deblocking_filter_control_present_flag=1");
  }

  const mbW = sps.picWidthInMbs;
  const mbH = sps.picHeightInMapUnits;
  const mbCount = mbW * mbH;
  const levels = new Int32Array(mbCount * LEVELS_PER_MB);
  const meta = new Int32Array(mbCount * META_STRIDE);
  const lumaNnz = new Uint8Array(mbCount * 16);
  const chromaNnz = new Uint8Array(mbCount * 8);
  const mvs = new Int32Array(mbCount * 2);
  const pred = new Int32Array(2);
  let prevQp = sliceQp;
  const isP = sliceType === "P";

  let mb = 0;
  while (mb < mbCount) {
    if (isP) {
      const skipRun = r.readUE();
      if (skipRun > 0) {
        if (mb + skipRun > mbCount) throw new Error("mb_skip_run exceeds picture size");
        for (let s = 0; s < skipRun; s++, mb++) {
          const mbx = mb % mbW;
          const mby = (mb / mbW) | 0;
          predictMotionVector({ mbWidth: mbW, mvs, mbX: mbx, mbY: mby }, pred);
          const mvX = pred[0];
          const mvY = pred[1];
          mvs[mb * 2] = mvX;
          mvs[mb * 2 + 1] = mvY;
          const mBase = mb * META_STRIDE;
          meta[mBase + META_TYPE] = MB_TYPE_INTER16;
          meta[mBase + META_CBP] = 0;
          meta[mBase + META_MV_X] = mvX;
          meta[mBase + META_MV_Y] = mvY;
          meta[mBase + META_QP] = prevQp;
        }
        continue;
      }
    }
    const mbTypeCode = r.readUE();
    const mbx = mb % mbW;
    const mby = (mb / mbW) | 0;
    const mBase = mb * META_STRIDE;
    let intra16Type = -1;
    if (isP) {
      if (mbTypeCode !== 0) {
        throw new Error(`Unsupported P-slice mb_type ${mbTypeCode} (WVC emits P_L0_16x16)`);
      }
    } else {
      intra16Type = mbTypeCode;
      if (intra16Type < 1 || intra16Type > 24) {
        throw new Error(`Unsupported I-slice mb_type ${mbTypeCode} (WVC emits Intra_16x16)`);
      }
    }

    let cbp: number;
    if (!isP) {
      const idx = intra16Type - 1;
      const predMode = idx & 3;
      const group = idx >> 2;
      const lumaCbp = group >= 3 ? 15 : 0;
      const chromaCbp = (group % 3) << 4;
      cbp = lumaCbp | chromaCbp;
      const chromaMode = r.readUE();
      if (chromaMode > 3) throw new Error(`Invalid intra_chroma_pred_mode ${chromaMode}`);
      const delta = r.readSE();
      prevQp = (((prevQp + delta) % 52) + 52) % 52;
      meta[mBase + META_TYPE] = MB_TYPE_INTRA16;
      meta[mBase + META_PRED_MODE] = predMode;
      meta[mBase + META_CHROMA_MODE] = chromaMode;
      meta[mBase + META_CBP] = cbp;
      meta[mBase + META_QP] = prevQp;
      parseIntraResidual(r, levels, lumaNnz, chromaNnz, mb, mbx, mby, mbW, cbp);
    } else {
      predictMotionVector({ mbWidth: mbW, mvs, mbX: mbx, mbY: mby }, pred);
      const mvdX = r.readSE();
      const mvdY = r.readSE();
      const mvX = pred[0] + mvdX;
      const mvY = pred[1] + mvdY;
      if (mvX < -2048 || mvX > 2047 || mvY < -2048 || mvY > 2047) {
        throw new Error("Motion vector out of range");
      }
      // WVC emits motion vectors in multiples of 8 quarter-pel units (an even
      // number of luma pixels), which makes both luma and 4:2:0 chroma
      // displacements integer samples. General fractional MC is not supported.
      if ((mvX & 7) !== 0 || (mvY & 7) !== 0) {
        throw new Error("WVC streams use motion vectors in multiples of 8 (quarter-pel units)");
      }
      mvs[mb * 2] = mvX;
      mvs[mb * 2 + 1] = mvY;
      const cbpCode = r.readUE();
      if (cbpCode > 47) throw new Error(`cbp codeNum ${cbpCode} out of range`);
      cbp = CBP_INTER_BY_CODE[cbpCode];
      if (((cbp >> 4) & 3) === 3) throw new Error("Invalid chroma coded_block_pattern");
      meta[mBase + META_TYPE] = MB_TYPE_INTER16;
      meta[mBase + META_CBP] = cbp;
      meta[mBase + META_MV_X] = mvX;
      meta[mBase + META_MV_Y] = mvY;
      if (cbp !== 0) {
        const delta = r.readSE();
        prevQp = (((prevQp + delta) % 52) + 52) % 52;
        meta[mBase + META_QP] = prevQp;
        parseInterResidual(r, levels, lumaNnz, chromaNnz, mb, mbx, mby, mbW, cbp);
      } else {
        meta[mBase + META_QP] = prevQp;
      }
    }
    mb++;
  }

  return {
    isKeyframe: isIdr,
    sliceType,
    sliceQp,
    frameNum,
    pocLsb,
    levels,
    meta,
  };
}
