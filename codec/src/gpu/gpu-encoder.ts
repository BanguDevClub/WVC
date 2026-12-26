/**
 * WebGPU encoder. Pixel-domain work runs in WGSL compute shaders; after each
 * frame only the quantized levels and macroblock metadata are read back for
 * serial CAVLC entropy coding on the CPU.
 */

import { encodeFrameChunk } from "../entropy.ts";
import { codedDimensions, packFrameVisible, packedLayout } from "../frame.ts";
import { validateFrame, type EncodedFrame, type EncoderOptions, type YuvFrame } from "../types.ts";
import { asBufferSource, requestWvcDevice, validatePipeline } from "./gpu-utils.ts";
import { ENCODE_WGSL } from "./wgsl/encode-wgsl.ts";

const PARAMS_BYTES = 64;
const DYNAMIC_ALIGN = 256;
/** Keep the readback staging buffer comfortably below the 256 MiB default maxBufferSize. */
const STAGING_BUDGET_BYTES = 160 * 1024 * 1024;

interface EncoderPipelines {
  me: GPUComputePipeline;
  encodeP: GPUComputePipeline;
  encodeI: GPUComputePipeline;
}

export class GpuEncoder {
  readonly backend = "gpu" as const;
  readonly width: number;
  readonly height: number;
  readonly qp: number;
  readonly gopSize: number;
  readonly searchRadius: number;

  private readonly device: GPUDevice;
  private readonly codedWidth: number;
  private readonly codedHeight: number;
  private readonly mbWidth: number;
  private readonly mbHeight: number;
  private readonly mbCount: number;
  private readonly numDiagonals: number;
  private readonly totalWords: number;
  private readonly levelsBytes: number;
  private readonly metaBytes: number;

  private readonly pipelines: EncoderPipelines;
  private readonly srcBuffer: GPUBuffer;
  private readonly recA: GPUBuffer;
  private readonly recB: GPUBuffer;
  private readonly levelsBuffer: GPUBuffer;
  private readonly metaBuffer: GPUBuffer;
  private readonly paramsBuffer: GPUBuffer;
  private readonly diagBuffer: GPUBuffer;
  private readonly levelsReadback: GPUBuffer;
  private readonly metaReadback: GPUBuffer;
  private readonly bindGroups: [GPUBindGroup, GPUBindGroup];

  private frameIndex = 0;
  private closed = false;

  private constructor(
    options: EncoderOptions,
    device: GPUDevice,
    pipelines: EncoderPipelines,
    resources: {
      codedWidth: number;
      codedHeight: number;
      mbWidth: number;
      mbHeight: number;
      mbCount: number;
      numDiagonals: number;
      totalWords: number;
      levelsBytes: number;
      metaBytes: number;
      srcBuffer: GPUBuffer;
      recA: GPUBuffer;
      recB: GPUBuffer;
      levelsBuffer: GPUBuffer;
      metaBuffer: GPUBuffer;
      paramsBuffer: GPUBuffer;
      diagBuffer: GPUBuffer;
      levelsReadback: GPUBuffer;
      metaReadback: GPUBuffer;
      bindGroups: [GPUBindGroup, GPUBindGroup];
    },
  ) {
    this.width = options.width;
    this.height = options.height;
    this.qp = options.qp ?? 26;
    this.gopSize = options.gopSize ?? 30;
    this.searchRadius = options.searchRadius ?? 8;
    this.device = device;
    this.pipelines = pipelines;
    this.codedWidth = resources.codedWidth;
    this.codedHeight = resources.codedHeight;
    this.mbWidth = resources.mbWidth;
    this.mbHeight = resources.mbHeight;
    this.mbCount = resources.mbCount;
    this.numDiagonals = resources.numDiagonals;
    this.totalWords = resources.totalWords;
    this.levelsBytes = resources.levelsBytes;
    this.metaBytes = resources.metaBytes;
    this.srcBuffer = resources.srcBuffer;
    this.recA = resources.recA;
    this.recB = resources.recB;
    this.levelsBuffer = resources.levelsBuffer;
    this.metaBuffer = resources.metaBuffer;
    this.paramsBuffer = resources.paramsBuffer;
    this.diagBuffer = resources.diagBuffer;
    this.levelsReadback = resources.levelsReadback;
    this.metaReadback = resources.metaReadback;
    this.bindGroups = resources.bindGroups;
  }

  static async create(options: EncoderOptions): Promise<GpuEncoder> {
    const { width, height } = options;
    if (!Number.isInteger(width) || !Number.isInteger(height) || width < 16 || height < 16) {
      throw new Error(`Invalid encoder dimensions ${width}x${height}`);
    }
    if (width % 2 !== 0 || height % 2 !== 0) {
      throw new Error("4:2:0 frames require even width and height");
    }
    const qp = options.qp ?? 26;
    if (!Number.isInteger(qp) || qp < 0 || qp > 51) {
      throw new Error("qp must be an integer in [0, 51]");
    }
    const gopSize = options.gopSize ?? 30;
    if (!Number.isInteger(gopSize) || gopSize < 1) {
      throw new Error("gopSize must be a positive integer");
    }
    const searchRadius = options.searchRadius ?? 8;
    if (!Number.isInteger(searchRadius) || searchRadius < 0 || searchRadius % 2 !== 0) {
      throw new Error("searchRadius must be a non-negative even integer");
    }

    const dims = codedDimensions(width, height);
    const mbWidth = dims.codedWidth >> 4;
    const mbHeight = dims.codedHeight >> 4;
    const mbCount = mbWidth * mbHeight;
    const numDiagonals = mbWidth + mbHeight - 1;
    const layout = packedLayout(dims.codedWidth, dims.codedHeight);
    const frameBytes = layout.totalWords * 4;
    const levelsBytes = mbCount * 400 * 4;
    const metaBytes = mbCount * 8 * 4;
    const device = await requestWvcDevice();

    const bindGroupLayout = device.createBindGroupLayout({
      label: "wvc-encoder-layout",
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        {
          binding: 6,
          visibility: GPUShaderStage.COMPUTE,
          buffer: { type: "read-only-storage", hasDynamicOffset: true },
        },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout] });
    const module = device.createShaderModule({ label: "wvc-encoder", code: ENCODE_WGSL });
    const [me, encodeP, encodeI] = await Promise.all([
      validatePipeline(device, module, "me", pipelineLayout, "wvc-me"),
      validatePipeline(device, module, "encode_p", pipelineLayout, "wvc-encode-p"),
      validatePipeline(device, module, "encode_i", pipelineLayout, "wvc-encode-i"),
    ]);

    const srcBuffer = device.createBuffer({
      label: "wvc-src",
      size: frameBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const frameUsage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    const recA = device.createBuffer({ label: "wvc-rec-a", size: frameBytes, usage: frameUsage });
    const recB = device.createBuffer({ label: "wvc-rec-b", size: frameBytes, usage: frameUsage });
    const levelsBuffer = device.createBuffer({
      label: "wvc-levels",
      size: levelsBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    const metaBuffer = device.createBuffer({
      label: "wvc-meta",
      size: metaBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST,
    });
    const paramsBuffer = device.createBuffer({
      label: "wvc-encoder-params",
      size: PARAMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const params = new Uint32Array(PARAMS_BYTES / 4);
    params[0] = dims.codedWidth;
    params[1] = dims.codedHeight;
    params[2] = mbWidth;
    params[3] = mbHeight;
    params[4] = qp;
    params[5] = searchRadius;
    params[6] = searchRadius + 1;
    params[7] = 0;
    device.queue.writeBuffer(paramsBuffer, 0, params);

    const diagBuffer = device.createBuffer({
      label: "wvc-encoder-diagonals",
      size: numDiagonals * DYNAMIC_ALIGN,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const diagWords = new Uint32Array((numDiagonals * DYNAMIC_ALIGN) / 4);
    for (let d = 0; d < numDiagonals; d++) {
      diagWords[(d * DYNAMIC_ALIGN) / 4] = d;
    }
    device.queue.writeBuffer(diagBuffer, 0, diagWords);

    const levelsReadback = device.createBuffer({
      label: "wvc-levels-readback",
      size: levelsBytes,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });
    const metaReadback = device.createBuffer({
      label: "wvc-meta-readback",
      size: metaBytes,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });

    const makeBindGroup = (refBuffer: GPUBuffer, recBuffer: GPUBuffer, label: string) =>
      device.createBindGroup({
        label,
        layout: bindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 1, resource: { buffer: srcBuffer } },
          { binding: 2, resource: { buffer: refBuffer } },
          { binding: 3, resource: { buffer: recBuffer } },
          { binding: 4, resource: { buffer: levelsBuffer } },
          { binding: 5, resource: { buffer: metaBuffer } },
          { binding: 6, resource: { buffer: diagBuffer, size: 4 } },
        ],
      });
    // Even frames write recA (referencing recB); odd frames write recB
    // (referencing recA). Frame 0 is an IDR and never reads the reference.
    const bg0 = makeBindGroup(recB, recA, "wvc-encoder-bg-even");
    const bg1 = makeBindGroup(recA, recB, "wvc-encoder-bg-odd");

    return new GpuEncoder(
      options,
      device,
      { me, encodeP, encodeI },
      {
        codedWidth: dims.codedWidth,
        codedHeight: dims.codedHeight,
        mbWidth,
        mbHeight,
        mbCount,
        numDiagonals,
        totalWords: layout.totalWords,
        levelsBytes,
        metaBytes,
        srcBuffer,
        recA,
        recB,
        levelsBuffer,
        metaBuffer,
        paramsBuffer,
        diagBuffer,
        levelsReadback,
        metaReadback,
        bindGroups: [bg0, bg1],
      },
    );
  }

  /** Encode a single frame (equivalent to a one-frame batch). */
  async encode(frame: YuvFrame): Promise<EncodedFrame> {
    const out = await this.encodeBatch([frame]);
    return out[0];
  }

  /**
   * Encode several frames as one GPU pipeline. Readbacks are staged into one
   * mapping, so the fixed WebGPU map latency and submission overhead are
   * amortized over the batch. Frames are still encoded in order on the GPU so
   * P-frame references remain exact.
   */
  async encodeBatch(frames: YuvFrame[]): Promise<EncodedFrame[]> {
    if (this.closed) throw new Error("GpuEncoder is closed");
    if (frames.length === 0) return [];
    for (const frame of frames) {
      validateFrame(frame);
      if (frame.width !== this.width || frame.height !== this.height) {
        throw new Error(
          `Frame is ${frame.width}x${frame.height}, encoder expects ${this.width}x${this.height}`,
        );
      }
    }

    const slotBytes = this.levelsBytes + this.metaBytes;
    const maxBatch = Math.max(1, Math.floor(STAGING_BUDGET_BYTES / slotBytes));
    const outputs: EncodedFrame[] = [];

    for (let start = 0; start < frames.length; start += maxBatch) {
      const batch = frames.slice(start, start + maxBatch);
      const stagingBytes = batch.length * slotBytes;
      const staging = this.device.createBuffer({
        label: "wvc-encode-staging",
        size: stagingBytes,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      const pending: { isKeyframe: boolean; frameIndex: number }[] = [];
      try {
        for (let i = 0; i < batch.length; i++) {
          const frameIndex = this.frameIndex + i;
          const isKeyframe = frameIndex % this.gopSize === 0;
          const words = packFrameVisible(batch[i]);
          this.device.queue.writeBuffer(this.srcBuffer, 0, asBufferSource(words));
          const bindGroup = this.bindGroups[frameIndex & 1];
          const encoder = this.device.createCommandEncoder({ label: "wvc-encode-frame" });
          if (isKeyframe) {
            // One compute pass per anti-diagonal: WebGPU guarantees memory
            // visibility between passes, so top/left intra references written
            // by the previous diagonal are safe to read.
            for (let d = 0; d < this.numDiagonals; d++) {
              const startX = d >= this.mbHeight - 1 ? d - (this.mbHeight - 1) : 0;
              const endX = Math.min(d, this.mbWidth - 1);
              const count = endX - startX + 1;
              const pass = encoder.beginComputePass({ label: `wvc-encode-i-diag-${d}` });
              pass.setPipeline(this.pipelines.encodeI);
              pass.setBindGroup(0, bindGroup, [d * DYNAMIC_ALIGN]);
              pass.dispatchWorkgroups(count, 1, 1);
              pass.end();
            }
          } else {
            const passMe = encoder.beginComputePass({ label: "wvc-motion-estimation" });
            passMe.setPipeline(this.pipelines.me);
            passMe.setBindGroup(0, bindGroup, [0]);
            passMe.dispatchWorkgroups(this.mbCount, 1, 1);
            passMe.end();

            const passEnc = encoder.beginComputePass({ label: "wvc-encode-p" });
            passEnc.setPipeline(this.pipelines.encodeP);
            passEnc.setBindGroup(0, bindGroup, [0]);
            passEnc.dispatchWorkgroups(this.mbCount, 1, 1);
            passEnc.end();
          }
          const slotOffset = i * slotBytes;
          encoder.copyBufferToBuffer(this.levelsBuffer, 0, staging, slotOffset, this.levelsBytes);
          encoder.copyBufferToBuffer(
            this.metaBuffer,
            0,
            staging,
            slotOffset + this.levelsBytes,
            this.metaBytes,
          );
          this.device.queue.submit([encoder.finish()]);
          pending.push({ isKeyframe, frameIndex });
        }
        await this.device.queue.onSubmittedWorkDone();
        await staging.mapAsync(GPUMapMode.READ, 0, stagingBytes);
        try {
          const mapped = staging.getMappedRange(0, stagingBytes);
          for (let i = 0; i < pending.length; i++) {
            const slotOffset = i * slotBytes;
            const levels = new Int32Array(mapped, slotOffset, this.levelsBytes >> 2);
            const meta = new Int32Array(mapped, slotOffset + this.levelsBytes, this.metaBytes >> 2);
            const { isKeyframe, frameIndex } = pending[i];
            const { chunk } = encodeFrameChunk(levels, meta, {
              width: this.width,
              height: this.height,
              codedWidth: this.codedWidth,
              codedHeight: this.codedHeight,
              mbWidth: this.mbWidth,
              mbHeight: this.mbHeight,
              qp: this.qp,
              gopSize: this.gopSize,
              frameIndex,
            });
            outputs.push({
              data: chunk,
              isKeyframe,
              frameIndex,
              byteLength: chunk.length,
            });
          }
        } finally {
          staging.unmap();
        }
      } finally {
        staging.destroy();
      }
      this.frameIndex += batch.length;
    }
    return outputs;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const buffer of [
      this.srcBuffer,
      this.recA,
      this.recB,
      this.levelsBuffer,
      this.metaBuffer,
      this.paramsBuffer,
      this.diagBuffer,
      this.levelsReadback,
      this.metaReadback,
    ]) {
      buffer.destroy();
    }
    this.device.destroy();
  }
}
