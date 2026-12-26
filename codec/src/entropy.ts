/**
 * Frame-level H.264 entropy encoder. Consumes the quantized coefficient and
 * macroblock metadata buffers produced by either the CPU or WebGPU backend and
 * emits an Annex B chunk (SPS+PPS+IDR on keyframes, one P slice otherwise).
 */

import { combineNC, writeResidualBlock, ZIGZAG_SCAN } from "./cavlc.ts";
import {
  BitWriter,
  buildNalUnit,
  buildPpsRbsp,
  buildSpsRbsp,
  concatBytes,
  FRAME_NUM_BITS,
  NAL_IDR,
  NAL_PPS,
  NAL_SLICE,
  NAL_SPS,
  POC_LSB_BITS,
} from "./format.ts";
import { BLOCK_COL, BLOCK_INDEX_AT, BLOCK_ROW, predictMotionVector } from "./prediction.ts";
import {
  CHROMA_U_LEVEL_OFFSET,
  CHROMA_V_LEVEL_OFFSET,
  LEVELS_PER_MB,
  LUMA_DC_LEVEL_OFFSET,
  META_CBP,
  META_CHROMA_MODE,
  META_MV_X,
  META_MV_Y,
  META_PRED_MODE,
  META_STRIDE,
  META_TYPE,
  MB_TYPE_INTER16,
  MB_TYPE_INTRA16,
} from "./types.ts";

/** Table 9-4: codeNum 0..47 -> inter coded_block_pattern. */
const CBP_INTER_BY_CODE = [
  0, 16, 1, 2, 4, 8, 32, 3, 5, 10, 12, 15, 47, 7, 11, 13, 14, 6, 9, 31, 35, 37, 42, 44, 33, 34, 36,
  40, 39, 43, 45, 46, 17, 18, 20, 24, 19, 21, 26, 28, 23, 27, 29, 30, 22, 25, 38, 41,
];
const CBP_TO_CODE_INTER = (() => {
  const map = new Int8Array(48).fill(-1);
  for (let code = 0; code < 48; code++) map[CBP_INTER_BY_CODE[code]] = code;
  return map;
})();

// Scratch arrays reused across macroblocks (encoding is synchronous).
const blockScratch = new Int32Array(16);
const acScratch = new Int32Array(15);
const dcScratch = new Int32Array(4);

export interface EntropyFrameContext {
  width: number;
  height: number;
  codedWidth: number;
  codedHeight: number;
  mbWidth: number;
  mbHeight: number;
  qp: number;
  gopSize: number;
  frameIndex: number;
}

export interface EncodedChunk {
  chunk: Uint8Array;
  isKeyframe: boolean;
}

/** Compute the H.264 I_16x16 mb_type from WVC macroblock metadata. */
export function intra16MbType(predMode: number, cbp: number): number {
  // Table 7-11: slots 0..3 are Vertical, Horizontal, DC and Plane; groups add
  // luma cbp (x4) and chroma cbp (x16 / x32), ordered 0, DC, DC+AC.
  const lumaFlag = (cbp & 15) !== 0 ? 1 : 0;
  const chromaCbp = (cbp >> 4) & 3;
  return 1 + predMode + 4 * ((lumaFlag ? 3 : 0) + chromaCbp);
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

function writeIntraResidual(
  w: BitWriter,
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
  const block = blockScratch;
  const ac = acScratch;

  // Intra16x16 luma DC: nC is derived from the left neighbour's block 5 and
  // the top neighbour's block 10 (AC non-zero counts).
  let nA = -1;
  let nB = -1;
  if (mbx > 0) nA = lumaNnz[(mb - 1) * 16 + 5];
  if (mby > 0) nB = lumaNnz[(mb - mbW) * 16 + 10];
  const dcNC = combineNC(nA, nB);
  for (let k = 0; k < 16; k++) {
    block[k] = levels[base + LUMA_DC_LEVEL_OFFSET + ZIGZAG_SCAN[k]];
  }
  writeResidualBlock(w, block, 16, dcNC);

  if ((cbp & 15) !== 0) {
    for (let b = 0; b < 16; b++) {
      const nC = nCLuma(lumaNnz, mb, mbx, mby, mbW, b);
      for (let k = 0; k < 15; k++) {
        ac[k] = levels[base + b * 16 + ZIGZAG_SCAN[k + 1]];
      }
      const tc = writeResidualBlock(w, ac, 15, nC);
      lumaNnz[mb * 16 + b] = tc;
    }
  }

  const chromaCbp = (cbp >> 4) & 3;
  if (chromaCbp !== 0) {
    const dc = dcScratch;
    for (let comp = 0; comp < 2; comp++) {
      const off = base + (comp === 0 ? CHROMA_U_LEVEL_OFFSET : CHROMA_V_LEVEL_OFFSET);
      for (let blk = 0; blk < 4; blk++) dc[blk] = levels[off + blk * 16];
      writeResidualBlock(w, dc, 4, -1, true);
    }
    if (chromaCbp === 2) {
      for (let comp = 0; comp < 2; comp++) {
        const off = base + (comp === 0 ? CHROMA_U_LEVEL_OFFSET : CHROMA_V_LEVEL_OFFSET);
        for (let blk = 0; blk < 4; blk++) {
          const nC = nCChroma(chromaNnz, mb, mbx, mby, mbW, comp, blk);
          for (let k = 0; k < 15; k++) {
            ac[k] = levels[off + blk * 16 + ZIGZAG_SCAN[k + 1]];
          }
          const tc = writeResidualBlock(w, ac, 15, nC);
          chromaNnz[mb * 8 + comp * 4 + blk] = tc;
        }
      }
    }
  }
}

function writeInterResidual(
  w: BitWriter,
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
  const block = blockScratch;
  const ac = acScratch;
  if ((cbp & 15) !== 0) {
    for (let group = 0; group < 4; group++) {
      if ((cbp & (1 << group)) === 0) continue;
      for (let sub = 0; sub < 4; sub++) {
        const b = group * 4 + sub;
        const nC = nCLuma(lumaNnz, mb, mbx, mby, mbW, b);
        for (let k = 0; k < 16; k++) {
          block[k] = levels[base + b * 16 + ZIGZAG_SCAN[k]];
        }
        const tc = writeResidualBlock(w, block, 16, nC);
        lumaNnz[mb * 16 + b] = tc;
      }
    }
  }
  const chromaCbp = (cbp >> 4) & 3;
  if (chromaCbp !== 0) {
    const dc = dcScratch;
    for (let comp = 0; comp < 2; comp++) {
      const off = base + (comp === 0 ? CHROMA_U_LEVEL_OFFSET : CHROMA_V_LEVEL_OFFSET);
      for (let blk = 0; blk < 4; blk++) dc[blk] = levels[off + blk * 16];
      writeResidualBlock(w, dc, 4, -1, true);
    }
    if (chromaCbp === 2) {
      for (let comp = 0; comp < 2; comp++) {
        const off = base + (comp === 0 ? CHROMA_U_LEVEL_OFFSET : CHROMA_V_LEVEL_OFFSET);
        for (let blk = 0; blk < 4; blk++) {
          const nC = nCChroma(chromaNnz, mb, mbx, mby, mbW, comp, blk);
          for (let k = 0; k < 15; k++) {
            ac[k] = levels[off + blk * 16 + ZIGZAG_SCAN[k + 1]];
          }
          const tc = writeResidualBlock(w, ac, 15, nC);
          chromaNnz[mb * 8 + comp * 4 + blk] = tc;
        }
      }
    }
  }
}

/** Convert quantized levels + macroblock metadata into an Annex B frame chunk. */
export function encodeFrameChunk(
  levels: Int32Array,
  meta: Int32Array,
  ctx: EntropyFrameContext,
): EncodedChunk {
  const { mbWidth: mbW, mbHeight: mbH, qp, gopSize, frameIndex } = ctx;
  const mbCount = mbW * mbH;
  const isKeyframe = frameIndex % gopSize === 0;
  const frameInGop = frameIndex % gopSize;
  const frameNum = frameInGop & ((1 << FRAME_NUM_BITS) - 1);
  const pocLsb = (frameInGop * 2) & ((1 << POC_LSB_BITS) - 1);

  const w = new BitWriter();
  w.writeUE(0); // first_mb_in_slice
  w.writeUE(isKeyframe ? 2 : 0); // slice_type: I (2) or P (0)
  w.writeUE(0); // pic_parameter_set_id
  w.writeBits(frameNum, FRAME_NUM_BITS);
  if (isKeyframe) {
    w.writeUE(0); // idr_pic_id
  }
  w.writeBits(pocLsb, POC_LSB_BITS);
  if (!isKeyframe) {
    w.writeBit(0); // num_ref_idx_active_override_flag
    w.writeBit(0); // ref_pic_list_modification_flag_l0
    w.writeBit(0); // adaptive_ref_pic_marking_mode_flag (nal_ref_idc != 0)
  } else {
    w.writeBit(0); // no_output_of_prior_pics_flag
    w.writeBit(0); // long_term_reference_flag
  }
  w.writeSE(qp - 26); // slice_qp_delta
  w.writeUE(1); // disable_deblocking_filter_idc = 1 (no in-loop deblocking)

  const lumaNnz = new Uint8Array(mbCount * 16);
  const chromaNnz = new Uint8Array(mbCount * 8);

  if (isKeyframe) {
    for (let mb = 0; mb < mbCount; mb++) {
      const mBase = mb * META_STRIDE;
      if (meta[mBase + META_TYPE] !== MB_TYPE_INTRA16) {
        throw new Error("Keyframe contains a non-Intra16 macroblock");
      }
      const mbx = mb % mbW;
      const mby = (mb / mbW) | 0;
      const predMode = meta[mBase + META_PRED_MODE];
      const chromaMode = meta[mBase + META_CHROMA_MODE];
      const cbp = meta[mBase + META_CBP];
      w.writeUE(intra16MbType(predMode, cbp));
      w.writeUE(chromaMode);
      w.writeSE(0); // mb_qp_delta
      writeIntraResidual(w, levels, lumaNnz, chromaNnz, mb, mbx, mby, mbW, cbp);
    }
  } else {
    const mvs = new Int32Array(mbCount * 2);
    for (let mb = 0; mb < mbCount; mb++) {
      mvs[mb * 2] = meta[mb * META_STRIDE + META_MV_X];
      mvs[mb * 2 + 1] = meta[mb * META_STRIDE + META_MV_Y];
    }
    const pred = new Int32Array(2);
    for (let mb = 0; mb < mbCount; mb++) {
      const mBase = mb * META_STRIDE;
      if (meta[mBase + META_TYPE] !== MB_TYPE_INTER16) {
        throw new Error("P frame contains an unsupported macroblock type");
      }
      const mbx = mb % mbW;
      const mby = (mb / mbW) | 0;
      const mvX = mvs[mb * 2];
      const mvY = mvs[mb * 2 + 1];
      predictMotionVector({ mbWidth: mbW, mvs, mbX: mbx, mbY: mby }, pred);
      const cbp = meta[mBase + META_CBP];
      const cbpCode = CBP_TO_CODE_INTER[cbp];
      if (cbpCode < 0) throw new Error(`Invalid inter coded_block_pattern ${cbp}`);
      w.writeUE(0); // mb_skip_run
      w.writeUE(0); // mb_type = P_L0_16x16
      w.writeSE(mvX - pred[0]);
      w.writeSE(mvY - pred[1]);
      w.writeUE(cbpCode);
      if (cbp !== 0) {
        w.writeSE(0); // mb_qp_delta
        writeInterResidual(w, levels, lumaNnz, chromaNnz, mb, mbx, mby, mbW, cbp);
      }
    }
  }
  w.writeTrailingBits();
  const sliceRbsp = w.finish();

  if (isKeyframe) {
    const sps = buildNalUnit(
      3,
      NAL_SPS,
      buildSpsRbsp({
        width: ctx.width,
        height: ctx.height,
        codedWidth: ctx.codedWidth,
        codedHeight: ctx.codedHeight,
        maxNumRefFrames: 1,
      }),
    );
    const pps = buildNalUnit(3, NAL_PPS, buildPpsRbsp());
    const idr = buildNalUnit(3, NAL_IDR, sliceRbsp);
    return { chunk: concatBytes(sps, pps, idr), isKeyframe: true };
  }
  const nal = buildNalUnit(2, NAL_SLICE, sliceRbsp);
  return { chunk: nal, isKeyframe: false };
}
