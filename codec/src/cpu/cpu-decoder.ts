/**
 * CPU WVC decoder: Annex B NAL parsing, CAVLC slice parsing, then sequential
 * macroblock reconstruction using the shared CPU reconstruction kernels.
 */

import {
  NAL_IDR,
  NAL_PPS,
  NAL_SLICE,
  NAL_SPS,
  parsePps,
  parseSps,
  splitAnnexB,
  type PpsInfo,
  type SpsInfo,
} from "../format.ts";
import { cropPaddedFrame } from "../frame.ts";
import { parseSliceNal, type ParsedSlice } from "../parser.ts";
import { reconstructInterMb, reconstructIntraMb } from "../reconstruct.ts";
import {
  createYuvFrame,
  META_CBP,
  META_CHROMA_MODE,
  META_MV_X,
  META_MV_Y,
  META_PRED_MODE,
  META_QP,
  META_STRIDE,
  META_TYPE,
  MB_TYPE_INTRA16,
  type DecodedFrame,
  type YuvFrame,
} from "../types.ts";

export class CpuDecoder {
  private sps: SpsInfo | null = null;
  private pps: PpsInfo | null = null;
  private reference: YuvFrame | null = null;
  private frameIndex = 0;

  reset(): void {
    this.sps = null;
    this.pps = null;
    this.reference = null;
    this.frameIndex = 0;
  }

  decode(data: Uint8Array): DecodedFrame[] {
    const frames: DecodedFrame[] = [];
    const units = splitAnnexB(data);
    for (const nal of units) {
      if (nal.nalType === NAL_SPS) {
        this.sps = parseSps(nal.rbsp);
      } else if (nal.nalType === NAL_PPS) {
        this.pps = parsePps(nal.rbsp);
      } else if (nal.nalType === NAL_SLICE || nal.nalType === NAL_IDR) {
        if (!this.sps || !this.pps) throw new Error("Slice received before SPS/PPS");
        const parsed = parseSliceNal(nal, this.sps, this.pps);
        frames.push(this.reconstructFrame(parsed, this.sps));
      }
    }
    return frames;
  }

  private reconstructFrame(parsed: ParsedSlice, sps: SpsInfo): DecodedFrame {
    const { levels, meta } = parsed;
    const mbW = sps.picWidthInMbs;
    const mbH = sps.picHeightInMapUnits;
    const mbCount = mbW * mbH;
    const rec = createYuvFrame(sps.codedWidth, sps.codedHeight);
    const needsRef = parsed.sliceType === "P";
    if (needsRef && !this.reference) {
      throw new Error("P slice decoded before a reference frame exists");
    }
    const ref = needsRef ? this.reference : null;
    for (let mb = 0; mb < mbCount; mb++) {
      const mBase = mb * META_STRIDE;
      const mbx = mb % mbW;
      const mby = (mb / mbW) | 0;
      const cbp = meta[mBase + META_CBP];
      const qp = meta[mBase + META_QP];
      if (meta[mBase + META_TYPE] === MB_TYPE_INTRA16) {
        reconstructIntraMb(
          rec,
          levels,
          mb,
          mbx,
          mby,
          meta[mBase + META_PRED_MODE],
          meta[mBase + META_CHROMA_MODE],
          cbp,
          qp,
        );
      } else {
        if (!ref) throw new Error("Inter macroblock found in an I slice");
        reconstructInterMb(
          rec,
          ref,
          levels,
          mb,
          mbx,
          mby,
          meta[mBase + META_MV_X],
          meta[mBase + META_MV_Y],
          cbp,
          qp,
        );
      }
    }
    this.reference = rec;
    const visible = cropPaddedFrame(rec, sps.width, sps.height);
    const frame: DecodedFrame = {
      ...visible,
      frameIndex: this.frameIndex++,
      isKeyframe: parsed.isKeyframe,
    };
    return frame;
  }
}

export function createCpuDecoder(): CpuDecoder {
  return new CpuDecoder();
}
