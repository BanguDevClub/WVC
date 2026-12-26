/**
 * Shared public types for WVC.
 *
 * WVC is an H.264/AVC (Baseline-profile subset) encoder and decoder. Pixel work
 * lives in WGSL compute shaders on the GPU; entropy coding (CAVLC) is serial by
 * definition and therefore runs on the CPU in both backends.
 */

export type Backend = "gpu" | "cpu" | "auto";

/** Planar 4:2:0 8-bit frame. Plane strides are tightly packed. */
export interface YuvFrame {
  width: number;
  height: number;
  y: Uint8Array;
  u: Uint8Array;
  v: Uint8Array;
}

/** One Annex B chunk emitted by the encoder. IDR chunks carry SPS + PPS. */
export interface EncodedFrame {
  data: Uint8Array;
  isKeyframe: boolean;
  frameIndex: number;
  byteLength: number;
}

/** One decoded, cropped frame. */
export interface DecodedFrame extends YuvFrame {
  frameIndex: number;
  isKeyframe: boolean;
}

export interface EncoderOptions {
  width: number;
  height: number;
  /** Constant QP per slice (0..51). Default 26. */
  qp?: number;
  /** Distance between IDR frames. Default 30. */
  gopSize?: number;
  /** Backend selection. `auto` prefers WebGPU. */
  backend?: Backend;
  /** Even luma search radius for P-frame motion estimation. Default 8. */
  searchRadius?: number;
}

export interface DecoderOptions {
  backend?: Backend;
}

export const META_STRIDE = 8;
export const META_TYPE = 0;
export const META_PRED_MODE = 1;
export const META_CHROMA_MODE = 2;
export const META_CBP = 3;
export const META_MV_X = 4;
export const META_MV_Y = 5;
/** QP used for the macroblock; constant when mb_qp_delta is zero. */
export const META_QP = 6;

export const LEVELS_PER_MB = 400;
export const LUMA_LEVEL_OFFSET = 0;
export const CHROMA_U_LEVEL_OFFSET = 256;
export const CHROMA_V_LEVEL_OFFSET = 320;
export const LUMA_DC_LEVEL_OFFSET = 384;

export const MB_TYPE_INTER16 = 0;
export const MB_TYPE_INTRA16 = 1;

export const align16 = (value: number): number => Math.ceil(value / 16) * 16;

export function validateFrame(frame: YuvFrame): void {
  const { width, height, y, u, v } = frame;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 16 || height < 16) {
    throw new Error(`Invalid frame dimensions ${width}x${height}`);
  }
  if (width % 2 !== 0 || height % 2 !== 0) {
    throw new Error("4:2:0 frames require even width and height");
  }
  if (y.length !== width * height) {
    throw new Error(`Luma plane has ${y.length} samples, expected ${width * height}`);
  }
  const cw = width >> 1;
  const ch = height >> 1;
  if (u.length !== cw * ch || v.length !== cw * ch) {
    throw new Error(`Chroma planes must contain ${cw * ch} samples`);
  }
}

export function createYuvFrame(width: number, height: number): YuvFrame {
  return {
    width,
    height,
    y: new Uint8Array(width * height),
    u: new Uint8Array((width >> 1) * (height >> 1)),
    v: new Uint8Array((width >> 1) * (height >> 1)),
  };
}

/** Fill a frame with neutral gray (Y=128, U=V=128). Useful for tests. */
export function createGrayFrame(width: number, height: number, luma = 128): YuvFrame {
  const frame = createYuvFrame(width, height);
  frame.y.fill(luma);
  frame.u.fill(128);
  frame.v.fill(128);
  return frame;
}

export function cloneFrame(frame: YuvFrame): YuvFrame {
  return {
    width: frame.width,
    height: frame.height,
    y: frame.y.slice(),
    u: frame.u.slice(),
    v: frame.v.slice(),
  };
}
