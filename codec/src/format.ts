/**
 * H.264 Annex B bitstream plumbing: bit reader/writer, Exp-Golomb codes, RBSP
 * emulation prevention, NAL unit framing, SPS/PPS (de)serialization.
 *
 * References: ITU-T H.264 clauses 7.3.1 (NAL unit syntax), 7.3.2.1 (SPS),
 * 7.3.2.2 (PPS), 7.3.3 (slice header), 9.1 (Exp-Golomb), Annex B.
 */

export const NAL_SLICE = 1;
export const NAL_IDR = 5;
export const NAL_SEI = 6;
export const NAL_SPS = 7;
export const NAL_PPS = 8;
export const NAL_AUD = 9;

export class BitWriter {
  private buf = new Uint8Array(1024);
  private len = 0;
  /** Pending bits (low `nbits` bits, MSB-first order). */
  private acc = 0;
  private nbits = 0;

  get bitLength(): number {
    return this.len * 8 + this.nbits;
  }

  private pushByte(byte: number): void {
    if (this.len === this.buf.length) {
      const next = new Uint8Array(this.buf.length * 2);
      next.set(this.buf);
      this.buf = next;
    }
    this.buf[this.len++] = byte;
  }

  writeBit(bit: number): void {
    this.writeBits(bit & 1, 1);
  }

  /** Writes the low `count` bits of `value`, most significant bit first. */
  writeBits(value: number, count: number): void {
    if (count <= 0) return;
    if (count > 24) {
      const high = count - 24;
      this.writeBits(Math.floor((value >>> 0) / 2 ** high), high);
      this.writeBits((value >>> 0) & 0xffffff, 24);
      return;
    }
    const v = (value & ((1 << count) - 1)) >>> 0;
    const acc = ((this.acc << count) | v) >>> 0;
    let nbits = this.nbits + count;
    while (nbits >= 8) {
      nbits -= 8;
      this.pushByte((acc >>> nbits) & 0xff);
    }
    this.acc = nbits === 0 ? 0 : acc & ((1 << nbits) - 1);
    this.nbits = nbits;
  }

  writeZeros(count: number): void {
    let left = count;
    while (left > 24) {
      this.writeBits(0, 24);
      left -= 24;
    }
    if (left > 0) this.writeBits(0, left);
  }

  /** ue(v): unsigned Exp-Golomb. The codeword is (value+1) in minimal bits. */
  writeUE(value: number): void {
    if (!Number.isInteger(value) || value < 0) {
      throw new Error(`writeUE expects a non-negative integer, got ${value}`);
    }
    const code = value + 1;
    let bits = 0;
    while (2 ** (bits + 1) <= code) bits++;
    // `bits` leading zeros followed by the (bits+1)-bit codeNum.
    this.writeBits(code, 2 * bits + 1);
  }

  /** se(v): signed Exp-Golomb mapped to codeNum = 2|v| - (v > 0 ? 1 : 0). */
  writeSE(value: number): void {
    if (!Number.isInteger(value)) throw new Error(`writeSE expects an integer, got ${value}`);
    this.writeUE(value <= 0 ? -2 * value : 2 * value - 1);
  }

  /** rbsp_trailing_bits(): stop bit followed by zero alignment bits. */
  writeTrailingBits(): void {
    if (this.nbits === 0) {
      this.pushByte(0x80);
    } else {
      this.writeBits(1, 8 - this.nbits);
    }
  }

  /** Zero-pad the current partial byte (used before byte-aligned fields). */
  alignZero(): void {
    if (this.nbits !== 0) this.writeBits(0, 8 - this.nbits);
  }

  /** Copy raw bytes that are already byte aligned. */
  writeBytes(data: Uint8Array): void {
    if (this.nbits !== 0) throw new Error("writeBytes requires byte alignment");
    for (const b of data) this.pushByte(b);
  }

  finish(): Uint8Array {
    if (this.nbits !== 0) this.alignZero();
    return this.buf.slice(0, this.len);
  }
}

export class BitReader {
  private pos = 0; // bit position
  constructor(public readonly data: Uint8Array) {}

  get bitPosition(): number {
    return this.pos;
  }

  get bitsLeft(): number {
    return this.data.length * 8 - this.pos;
  }

  readBit(): number {
    if (this.pos >= this.data.length * 8) throw new Error("BitReader: out of data");
    const byte = this.data[this.pos >> 3];
    const bit = (byte >> (7 - (this.pos & 7))) & 1;
    this.pos++;
    return bit;
  }

  readBits(count: number): number {
    if (count < 0 || count > 32) throw new Error(`BitReader.readBits: bad count ${count}`);
    let value = 0;
    for (let i = 0; i < count; i++) value = value * 2 + this.readBit();
    return value;
  }

  readUE(): number {
    let zeros = 0;
    while (this.readBit() === 0) {
      zeros++;
      if (zeros > 30) throw new Error("BitReader.readUE: code too long");
    }
    if (zeros === 0) return 0;
    return 2 ** zeros - 1 + this.readBits(zeros);
  }

  readSE(): number {
    const code = this.readUE();
    return code % 2 === 0 ? -(code >> 1) : (code + 1) >> 1;
  }

  byteAlign(): void {
    const rem = this.pos & 7;
    if (rem !== 0) this.pos += 8 - rem;
  }

  /** Read `count` bytes after aligning to a byte boundary. */
  readAlignedBytes(count: number): Uint8Array {
    this.byteAlign();
    const start = this.pos >> 3;
    const end = start + count;
    if (end > this.data.length) throw new Error("BitReader: out of data");
    this.pos = end * 8;
    return this.data.subarray(start, end);
  }
}

/** Convert a NAL payload (with emulation prevention bytes) to RBSP. */
export function unescapeRbsp(data: Uint8Array): Uint8Array {
  const out = new Uint8Array(data.length);
  let n = 0;
  let zeros = 0;
  for (let i = 0; i < data.length; i++) {
    const b = data[i];
    if (zeros >= 2 && b === 3) {
      // Emulation prevention byte: drop it and reset zero counter, next byte
      // may legitimately be 0..3.
      zeros = 0;
      continue;
    }
    out[n++] = b;
    zeros = b === 0 ? zeros + 1 : 0;
  }
  return out.slice(0, n);
}

/** Convert RBSP to a NAL payload by inserting emulation prevention bytes. */
export function escapeRbsp(rbsp: Uint8Array): Uint8Array {
  const out: number[] = [];
  let zeros = 0;
  for (let i = 0; i < rbsp.length; i++) {
    const b = rbsp[i];
    if (zeros >= 2 && b <= 3) {
      out.push(3);
      zeros = 0;
    }
    out.push(b);
    zeros = b === 0 ? zeros + 1 : 0;
  }
  return Uint8Array.from(out);
}

export interface NalUnit {
  nalRefIdc: number;
  nalType: number;
  /** Raw NAL payload bytes (header stripped, emulation prevention intact). */
  payload: Uint8Array;
  /** Unescaped RBSP bytes. */
  rbsp: Uint8Array;
}

/** Build an Annex B NAL unit with a 4-byte start code. */
export function buildNalUnit(nalRefIdc: number, nalType: number, rbsp: Uint8Array): Uint8Array {
  const escaped = escapeRbsp(rbsp);
  const out = new Uint8Array(5 + escaped.length);
  out[0] = 0;
  out[1] = 0;
  out[2] = 0;
  out[3] = 1;
  out[4] = ((nalRefIdc & 3) << 5) | (nalType & 0x1f);
  out.set(escaped, 5);
  return out;
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/** Split an Annex B byte stream into NAL units. */
export function splitAnnexB(data: Uint8Array): NalUnit[] {
  const starts: { pos: number; len: number }[] = [];
  for (let i = 0; i + 2 < data.length; ) {
    if (data[i] === 0 && data[i + 1] === 0) {
      if (data[i + 2] === 1) {
        starts.push({ pos: i, len: 3 });
        i += 3;
        continue;
      }
      if (i + 3 < data.length && data[i + 2] === 0 && data[i + 3] === 1) {
        starts.push({ pos: i, len: 4 });
        i += 4;
        continue;
      }
    }
    i++;
  }
  const units: NalUnit[] = [];
  for (let s = 0; s < starts.length; s++) {
    const payloadStart = starts[s].pos + starts[s].len;
    let payloadEnd = s + 1 < starts.length ? starts[s + 1].pos : data.length;
    // Drop zero bytes that precede the next start code / trailing_zero_8bits.
    while (payloadEnd > payloadStart && data[payloadEnd - 1] === 0) payloadEnd--;
    if (payloadEnd <= payloadStart) continue;
    const header = data[payloadStart];
    const forbidden = header >> 7;
    if (forbidden !== 0) throw new Error("NAL unit has forbidden_zero_bit set");
    const nalRefIdc = (header >> 5) & 3;
    const nalType = header & 0x1f;
    const payload = data.subarray(payloadStart + 1, payloadEnd);
    units.push({ nalRefIdc, nalType, payload, rbsp: unescapeRbsp(payload) });
  }
  return units;
}

export interface SpsInfo {
  profileIdc: number;
  levelIdc: number;
  spsId: number;
  log2MaxFrameNum: number;
  log2MaxPicOrderCntLsb: number;
  maxNumRefFrames: number;
  picWidthInMbs: number;
  picHeightInMapUnits: number;
  frameMbsOnlyFlag: number;
  direct8x8InferenceFlag: number;
  frameCropping: boolean;
  cropLeft: number;
  cropRight: number;
  cropTop: number;
  cropBottom: number;
  /** Coded luma dimensions (multiples of 16). */
  codedWidth: number;
  codedHeight: number;
  /** Visible (cropped) luma dimensions. */
  width: number;
  height: number;
  chromaFormatIdc: number;
}

export interface PpsInfo {
  ppsId: number;
  spsId: number;
  entropyCodingModeFlag: number;
  bottomFieldPicOrderInFramePresentFlag: number;
  numRefIdxL0DefaultActiveMinus1: number;
  numRefIdxL1DefaultActiveMinus1: number;
  weightedPredFlag: number;
  weightedBipredIdc: number;
  picInitQpMinus26: number;
  chromaQpIndexOffset: number;
  deblockingFilterControlPresentFlag: number;
  constrainedIntraPredFlag: number;
  redundantPicCntPresentFlag: number;
}

/** WVC SPS uses log2_max_frame_num_minus4 = 4 and the same for POC LSB. */
export const FRAME_NUM_BITS = 8;
export const POC_LSB_BITS = 8;

export function chooseLevelIdc(picWidthInMbs: number, picHeightInMbs: number): number {
  const mbCount = picWidthInMbs * picHeightInMbs;
  if (mbCount <= 3600) return 31;
  if (mbCount <= 8192) return 40;
  if (mbCount <= 22080) return 50;
  return 51;
}

export interface SpsBuildOptions {
  width: number;
  height: number;
  codedWidth: number;
  codedHeight: number;
  maxNumRefFrames?: number;
}

/** Serialize a Constrained Baseline SPS (profile_idc 66) into RBSP bytes. */
export function buildSpsRbsp(opts: SpsBuildOptions): Uint8Array {
  const mbW = opts.codedWidth >> 4;
  const mbH = opts.codedHeight >> 4;
  const cropLeft = 0;
  const cropRight = (opts.codedWidth - opts.width) >> 1;
  const cropTop = 0;
  const cropBottom = (opts.codedHeight - opts.height) >> 1;
  if ((opts.codedWidth - opts.width) % 2 !== 0 || (opts.codedHeight - opts.height) % 2 !== 0) {
    throw new Error("4:2:0 frame crop units are two luma samples");
  }
  const w = new BitWriter();
  w.writeBits(66, 8); // profile_idc = Baseline
  w.writeBit(1); // constraint_set0_flag
  w.writeBit(1); // constraint_set1_flag (Constrained Baseline)
  w.writeBit(0); // constraint_set2_flag
  w.writeBit(0); // constraint_set3_flag
  w.writeBit(0); // constraint_set4_flag
  w.writeBit(0); // constraint_set5_flag
  w.writeBits(0, 2); // reserved_zero_2bits
  w.writeBits(chooseLevelIdc(mbW, mbH), 8);
  w.writeUE(0); // seq_parameter_set_id
  w.writeUE(4); // log2_max_frame_num_minus4 -> 8-bit frame_num
  w.writeUE(0); // pic_order_cnt_type = 0
  w.writeUE(4); // log2_max_pic_order_cnt_lsb_minus4 -> 8-bit POC LSB
  w.writeUE(opts.maxNumRefFrames ?? 1);
  w.writeBit(0); // gaps_in_frame_num_value_allowed_flag
  w.writeUE(mbW - 1); // pic_width_in_mbs_minus1
  w.writeUE(mbH - 1); // pic_height_in_map_units_minus1
  w.writeBit(1); // frame_mbs_only_flag
  w.writeBit(1); // direct_8x8_inference_flag
  const cropping = cropLeft + cropRight + cropTop + cropBottom > 0;
  w.writeBit(cropping ? 1 : 0);
  if (cropping) {
    w.writeUE(cropLeft);
    w.writeUE(cropRight);
    w.writeUE(cropTop);
    w.writeUE(cropBottom);
  }
  w.writeBit(0); // vui_parameters_present_flag
  w.writeTrailingBits();
  return w.finish();
}

/** Serialize the WVC PPS (CAVLC, one slice group, deblocking disabled in-slice). */
export function buildPpsRbsp(): Uint8Array {
  const w = new BitWriter();
  w.writeUE(0); // pic_parameter_set_id
  w.writeUE(0); // seq_parameter_set_id
  w.writeBit(0); // entropy_coding_mode_flag = CAVLC
  w.writeBit(0); // bottom_field_pic_order_in_frame_present_flag
  w.writeUE(0); // num_slice_groups_minus1
  w.writeUE(0); // num_ref_idx_l0_default_active_minus1
  w.writeUE(0); // num_ref_idx_l1_default_active_minus1
  w.writeBit(0); // weighted_pred_flag
  w.writeBits(0, 2); // weighted_bipred_idc
  w.writeSE(0); // pic_init_qp_minus26
  w.writeSE(0); // pic_init_qs_minus26
  w.writeSE(0); // chroma_qp_index_offset
  w.writeBit(1); // deblocking_filter_control_present_flag
  w.writeBit(0); // constrained_intra_pred_flag
  w.writeBit(0); // redundant_pic_cnt_present_flag
  w.writeTrailingBits();
  return w.finish();
}

export function parseSps(rbsp: Uint8Array): SpsInfo {
  const r = new BitReader(rbsp);
  const profileIdc = r.readBits(8);
  r.readBits(8); // constraint flags + reserved
  const levelIdc = r.readBits(8);
  const spsId = r.readUE();
  if (profileIdc !== 66) {
    throw new Error(
      `Unsupported SPS profile_idc ${profileIdc}; WVC decodes Constrained Baseline (66)`,
    );
  }
  const chromaFormatIdc = 1; // 4:2:0 implied by Baseline
  const log2MaxFrameNum = r.readUE() + 4;
  const picOrderCntType = r.readUE();
  if (picOrderCntType !== 0) {
    throw new Error(`WVC supports pic_order_cnt_type 0 only (got ${picOrderCntType})`);
  }
  const log2MaxPicOrderCntLsb = r.readUE() + 4;
  const maxNumRefFrames = r.readUE();
  r.readBit(); // gaps_in_frame_num_value_allowed_flag
  const picWidthInMbs = r.readUE() + 1;
  const picHeightInMapUnits = r.readUE() + 1;
  const frameMbsOnlyFlag = r.readBit();
  if (frameMbsOnlyFlag === 0) throw new Error("Interlaced H.264 is not supported by WVC");
  // mb_adaptive_frame_field_flag is present only when frame_mbs_only_flag == 0.
  const direct8x8InferenceFlag = r.readBit();
  const frameCropping = r.readBit() === 1;
  let cropLeft = 0;
  let cropRight = 0;
  let cropTop = 0;
  let cropBottom = 0;
  if (frameCropping) {
    cropLeft = r.readUE();
    cropRight = r.readUE();
    cropTop = r.readUE();
    cropBottom = r.readUE();
  }
  const vuiPresent = r.readBit();
  if (vuiPresent) {
    // Parameter sets never need VUI for WVC decoding; ignore the rest of RBSP.
  }
  const codedWidth = picWidthInMbs * 16;
  const codedHeight = picHeightInMapUnits * 16;
  const width = codedWidth - (cropLeft + cropRight) * 2;
  const height = codedHeight - (cropTop + cropBottom) * 2;
  return {
    profileIdc,
    levelIdc,
    spsId,
    log2MaxFrameNum,
    log2MaxPicOrderCntLsb,
    maxNumRefFrames,
    picWidthInMbs,
    picHeightInMapUnits,
    frameMbsOnlyFlag,
    direct8x8InferenceFlag,
    frameCropping,
    cropLeft,
    cropRight,
    cropTop,
    cropBottom,
    codedWidth,
    codedHeight,
    width,
    height,
    chromaFormatIdc,
  };
}

export function parsePps(rbsp: Uint8Array): PpsInfo {
  const r = new BitReader(rbsp);
  const ppsId = r.readUE();
  const spsId = r.readUE();
  const entropyCodingModeFlag = r.readBit();
  const bottomFieldPicOrderInFramePresentFlag = r.readBit();
  const numSliceGroupsMinus1 = r.readUE();
  if (numSliceGroupsMinus1 !== 0) throw new Error("Slice groups are not supported by WVC");
  const numRefIdxL0DefaultActiveMinus1 = r.readUE();
  const numRefIdxL1DefaultActiveMinus1 = r.readUE();
  const weightedPredFlag = r.readBit();
  const weightedBipredIdc = r.readBits(2);
  const picInitQpMinus26 = r.readSE();
  r.readSE(); // pic_init_qs_minus26
  const chromaQpIndexOffset = r.readSE();
  const deblockingFilterControlPresentFlag = r.readBit();
  const constrainedIntraPredFlag = r.readBit();
  const redundantPicCntPresentFlag = r.readBit();
  return {
    ppsId,
    spsId,
    entropyCodingModeFlag,
    bottomFieldPicOrderInFramePresentFlag,
    numRefIdxL0DefaultActiveMinus1,
    numRefIdxL1DefaultActiveMinus1,
    weightedPredFlag,
    weightedBipredIdc,
    picInitQpMinus26,
    chromaQpIndexOffset,
    deblockingFilterControlPresentFlag,
    constrainedIntraPredFlag,
    redundantPicCntPresentFlag,
  };
}
