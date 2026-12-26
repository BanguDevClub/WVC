/**
 * WVC — WebGPU/WGSL H.264/AVC codec.
 *
 * Public entry points: createEncoder() selects the WebGPU backend when
 * available (or when forced) and falls back to the CPU reference backend.
 */

import { CpuEncoder } from "./src/cpu/cpu-encoder.ts";
import { CpuDecoder } from "./src/cpu/cpu-decoder.ts";
import { GpuDecoder } from "./src/gpu/gpu-decoder.ts";
import { GpuEncoder } from "./src/gpu/gpu-encoder.ts";
import type {
  DecodedFrame,
  DecoderOptions,
  EncodedFrame,
  EncoderOptions,
  YuvFrame,
} from "./src/types.ts";

export * from "./src/types.ts";
export * from "./src/metrics.ts";
export * from "./src/format.ts";
export * from "./src/transform.ts";
export * from "./src/prediction.ts";
export { CpuEncoder } from "./src/cpu/cpu-encoder.ts";
export { CpuDecoder } from "./src/cpu/cpu-decoder.ts";

export interface WvcEncoder {
  readonly backend: "gpu" | "cpu";
  readonly width: number;
  readonly height: number;
  readonly qp: number;
  readonly gopSize: number;
  encode(frame: YuvFrame): Promise<EncodedFrame>;
  /** Encode frames in order, amortizing GPU readback latency over a batch. */
  encodeBatch(frames: YuvFrame[]): Promise<EncodedFrame[]>;
  close(): void;
}

export interface WvcDecoder {
  readonly backend: "gpu" | "cpu";
  decode(data: Uint8Array): Promise<DecodedFrame[]>;
  close(): void;
}

/** Adapter wrapper so CPU backend also exposes the async WvcEncoder API. */
class CpuEncoderAdapter implements WvcEncoder {
  readonly backend = "cpu" as const;
  private readonly inner: CpuEncoder;

  constructor(options: EncoderOptions) {
    this.inner = new CpuEncoder(options);
  }

  get width(): number {
    return this.inner.width;
  }
  get height(): number {
    return this.inner.height;
  }
  get qp(): number {
    return this.inner.qp;
  }
  get gopSize(): number {
    return this.inner.gopSize;
  }

  async encode(frame: YuvFrame): Promise<EncodedFrame> {
    return this.inner.encode(frame);
  }

  async encodeBatch(frames: YuvFrame[]): Promise<EncodedFrame[]> {
    return this.inner.encodeBatch(frames);
  }

  close(): void {}
}

class CpuDecoderAdapter implements WvcDecoder {
  readonly backend = "cpu" as const;
  private readonly inner = new CpuDecoder();

  async decode(data: Uint8Array): Promise<DecodedFrame[]> {
    return this.inner.decode(data);
  }

  close(): void {}
}

export async function hasWebGPU(): Promise<boolean> {
  try {
    const gpu = (globalThis.navigator as Navigator | undefined)?.gpu;
    if (!gpu) return false;
    const adapter = await gpu.requestAdapter();
    return adapter !== null;
  } catch {
    return false;
  }
}

export async function createEncoder(options: EncoderOptions): Promise<WvcEncoder> {
  const backend = options.backend ?? "auto";
  if (backend === "cpu") return new CpuEncoderAdapter(options);
  if (backend === "gpu") {
    return GpuEncoder.create(options);
  }
  if (await hasWebGPU()) {
    try {
      return await GpuEncoder.create(options);
    } catch (error) {
      console.warn("WVC: WebGPU encoder unavailable, falling back to CPU:", error);
    }
  }
  return new CpuEncoderAdapter(options);
}

export async function createDecoder(options: DecoderOptions = {}): Promise<WvcDecoder> {
  const backend = options.backend ?? "auto";
  if (backend === "cpu") return new CpuDecoderAdapter();
  if (backend === "gpu") {
    return GpuDecoder.create();
  }
  if (await hasWebGPU()) {
    try {
      return await GpuDecoder.create();
    } catch (error) {
      console.warn("WVC: WebGPU decoder unavailable, falling back to CPU:", error);
    }
  }
  return new CpuDecoderAdapter();
}
