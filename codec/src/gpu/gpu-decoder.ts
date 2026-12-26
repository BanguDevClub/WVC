/**
 * WebGPU decoder. Slice headers, CAVLC coefficients and metadata are parsed on
 * the CPU (serial entropy syntax); all pixel reconstruction (inverse quant,
 * inverse transforms, intra/inter prediction, wavefront scheduling) runs in
 * WGSL compute shaders.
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
import { codedDimensions, packedLayout, unpackPackedFrame } from "../frame.ts";
import { parseSliceNal, type ParsedSlice } from "../parser.ts";
import type { DecodedFrame } from "../types.ts";
import { asBufferSource, requestWvcDevice, validatePipeline } from "./gpu-utils.ts";
import { DECODE_WGSL } from "./wgsl/decode-wgsl.ts";

const PARAMS_BYTES = 64;
const DYNAMIC_ALIGN = 256;
const STAGING_BUDGET_BYTES = 160 * 1024 * 1024;

interface DecoderPipelines {
  decodeP: GPUComputePipeline;
  decodeI: GPUComputePipeline;
}

interface DecoderResources {
  key: string;
  codedWidth: number;
  codedHeight: number;
  mbWidth: number;
  mbHeight: number;
  mbCount: number;
  numDiagonals: number;
  frameBytes: number;
  levelsBytes: number;
  metaBytes: number;
  paramsBuffer: GPUBuffer;
  diagBuffer: GPUBuffer;
  levelsBuffer: GPUBuffer;
  metaBuffer: GPUBuffer;
  recA: GPUBuffer;
  recB: GPUBuffer;
  readback: GPUBuffer;
  bindGroups: [GPUBindGroup, GPUBindGroup];
}

export class GpuDecoder {
  readonly backend = "gpu" as const;
  private readonly device: GPUDevice;
  private readonly pipelines: DecoderPipelines;
  private readonly bindGroupLayout: GPUBindGroupLayout;
  private sps: SpsInfo | null = null;
  private pps: PpsInfo | null = null;
  private resources: DecoderResources | null = null;
  private frameIndex = 0;
  private closed = false;

  private constructor(
    device: GPUDevice,
    pipelines: DecoderPipelines,
    bindGroupLayout: GPUBindGroupLayout,
  ) {
    this.device = device;
    this.pipelines = pipelines;
    this.bindGroupLayout = bindGroupLayout;
  }

  static async create(): Promise<GpuDecoder> {
    const device = await requestWvcDevice();
    const bindGroupLayout = device.createBindGroupLayout({
      label: "wvc-decoder-layout",
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: "read-only-storage" } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: "storage" } },
        {
          binding: 5,
          visibility: GPUShaderStage.COMPUTE,
          buffer: { type: "read-only-storage", hasDynamicOffset: true },
        },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout] });
    const module = device.createShaderModule({ label: "wvc-decoder", code: DECODE_WGSL });
    const [decodeP, decodeI] = await Promise.all([
      validatePipeline(device, module, "decode_p", pipelineLayout, "wvc-decode-p"),
      validatePipeline(device, module, "decode_i", pipelineLayout, "wvc-decode-i"),
    ]);
    return new GpuDecoder(device, { decodeP, decodeI }, bindGroupLayout);
  }

  private destroyResources(): void {
    const r = this.resources;
    if (!r) return;
    for (const buffer of [
      r.paramsBuffer,
      r.diagBuffer,
      r.levelsBuffer,
      r.metaBuffer,
      r.recA,
      r.recB,
      r.readback,
    ]) {
      buffer.destroy();
    }
    this.resources = null;
  }

  private ensureResources(sps: SpsInfo): DecoderResources {
    const dims = codedDimensions(sps.codedWidth, sps.codedHeight);
    const mbWidth = sps.picWidthInMbs;
    const mbHeight = sps.picHeightInMapUnits;
    const key = `${sps.codedWidth}x${sps.codedHeight}`;
    if (this.resources && this.resources.key === key) return this.resources;
    this.destroyResources();

    const mbCount = mbWidth * mbHeight;
    const numDiagonals = mbWidth + mbHeight - 1;
    const layout = packedLayout(dims.codedWidth, dims.codedHeight);
    const frameBytes = layout.totalWords * 4;
    const levelsBytes = mbCount * 400 * 4;
    const metaBytes = mbCount * 8 * 4;

    const paramsBuffer = this.device.createBuffer({
      label: "wvc-decoder-params",
      size: PARAMS_BYTES,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const params = new Uint32Array(PARAMS_BYTES / 4);
    params[0] = dims.codedWidth;
    params[1] = dims.codedHeight;
    params[2] = mbWidth;
    params[3] = mbHeight;
    this.device.queue.writeBuffer(paramsBuffer, 0, params);

    const diagBuffer = this.device.createBuffer({
      label: "wvc-decoder-diagonals",
      size: numDiagonals * DYNAMIC_ALIGN,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const diagWords = new Uint32Array((numDiagonals * DYNAMIC_ALIGN) / 4);
    for (let d = 0; d < numDiagonals; d++) {
      diagWords[(d * DYNAMIC_ALIGN) / 4] = d;
    }
    this.device.queue.writeBuffer(diagBuffer, 0, diagWords);

    const levelsBuffer = this.device.createBuffer({
      label: "wvc-decoder-levels",
      size: levelsBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const metaBuffer = this.device.createBuffer({
      label: "wvc-decoder-meta",
      size: metaBytes,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
    });
    const frameUsage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
    const recA = this.device.createBuffer({
      label: "wvc-decoder-rec-a",
      size: frameBytes,
      usage: frameUsage,
    });
    const recB = this.device.createBuffer({
      label: "wvc-decoder-rec-b",
      size: frameBytes,
      usage: frameUsage,
    });
    const readback = this.device.createBuffer({
      label: "wvc-decoder-readback",
      size: frameBytes,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    });

    const makeBindGroup = (refBuffer: GPUBuffer, recBuffer: GPUBuffer, label: string) =>
      this.device.createBindGroup({
        label,
        layout: this.bindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 1, resource: { buffer: levelsBuffer } },
          { binding: 2, resource: { buffer: metaBuffer } },
          { binding: 3, resource: { buffer: refBuffer } },
          { binding: 4, resource: { buffer: recBuffer } },
          { binding: 5, resource: { buffer: diagBuffer, size: 4 } },
        ],
      });
    // Even frames reconstruct into recA (reading recB); odd frames the reverse.
    const bg0 = makeBindGroup(recB, recA, "wvc-decoder-bg-even");
    const bg1 = makeBindGroup(recA, recB, "wvc-decoder-bg-odd");

    const resources: DecoderResources = {
      key,
      codedWidth: dims.codedWidth,
      codedHeight: dims.codedHeight,
      mbWidth,
      mbHeight,
      mbCount,
      numDiagonals,
      frameBytes,
      levelsBytes,
      metaBytes,
      paramsBuffer,
      diagBuffer,
      levelsBuffer,
      metaBuffer,
      recA,
      recB,
      readback,
      bindGroups: [bg0, bg1],
    };
    this.resources = resources;
    return resources;
  }

  /**
   * Decode every slice in an Annex B chunk. Slices are queued on the GPU
   * back-to-back (CPU CAVLC parsing of frame N+1 overlaps GPU reconstruction of
   * frame N) and reconstructed frames are staged into one batched readback.
   */
  async decode(data: Uint8Array): Promise<DecodedFrame[]> {
    if (this.closed) throw new Error("GpuDecoder is closed");
    const slices: { parsed: ParsedSlice; sps: SpsInfo; resources: DecoderResources }[] = [];
    for (const nal of splitAnnexB(data)) {
      if (nal.nalType === NAL_SPS) {
        this.sps = parseSps(nal.rbsp);
        this.ensureResources(this.sps);
      } else if (nal.nalType === NAL_PPS) {
        this.pps = parsePps(nal.rbsp);
      } else if (nal.nalType === NAL_SLICE || nal.nalType === NAL_IDR) {
        if (!this.sps || !this.pps) throw new Error("Slice received before SPS/PPS");
        const resources = this.ensureResources(this.sps);
        slices.push({ parsed: parseSliceNal(nal, this.sps, this.pps), sps: this.sps, resources });
      }
    }
    if (slices.length === 0) return [];

    const frames: DecodedFrame[] = [];
    const baseFrameIndex = this.frameIndex;
    let slot = 0;
    while (slot < slices.length) {
      const r = slices[slot].resources;
      const perFrame = r.frameBytes;
      const maxBatch = Math.max(1, Math.floor(STAGING_BUDGET_BYTES / perFrame));
      const count = Math.min(maxBatch, slices.length - slot);
      const stagingBytes = count * perFrame;
      const staging = this.device.createBuffer({
        label: "wvc-decode-staging",
        size: stagingBytes,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      try {
        for (let i = 0; i < count; i++) {
          const { parsed } = slices[slot + i];
          const frameIndex = baseFrameIndex + slot + i;
          const bg = r.bindGroups[frameIndex & 1];
          const recBuffer = (frameIndex & 1) === 0 ? r.recA : r.recB;
          this.device.queue.writeBuffer(r.levelsBuffer, 0, asBufferSource(parsed.levels));
          this.device.queue.writeBuffer(r.metaBuffer, 0, asBufferSource(parsed.meta));
          const encoder = this.device.createCommandEncoder({ label: "wvc-decode-frame" });
          if (parsed.sliceType === "I") {
            for (let d = 0; d < r.numDiagonals; d++) {
              const startX = d >= r.mbHeight - 1 ? d - (r.mbHeight - 1) : 0;
              const endX = Math.min(d, r.mbWidth - 1);
              const n = endX - startX + 1;
              const pass = encoder.beginComputePass({ label: `wvc-decode-i-diag-${d}` });
              pass.setPipeline(this.pipelines.decodeI);
              pass.setBindGroup(0, bg, [d * DYNAMIC_ALIGN]);
              pass.dispatchWorkgroups(n, 1, 1);
              pass.end();
            }
          } else {
            const pass = encoder.beginComputePass({ label: "wvc-decode-p" });
            pass.setPipeline(this.pipelines.decodeP);
            pass.setBindGroup(0, bg, [0]);
            pass.dispatchWorkgroups(r.mbCount, 1, 1);
            pass.end();
          }
          encoder.copyBufferToBuffer(recBuffer, 0, staging, i * perFrame, perFrame);
          this.device.queue.submit([encoder.finish()]);
        }
        await this.device.queue.onSubmittedWorkDone();
        await staging.mapAsync(GPUMapMode.READ, 0, stagingBytes);
        try {
          const bytes = new Uint8Array(staging.getMappedRange(0, stagingBytes));
          for (let i = 0; i < count; i++) {
            const entry = slices[slot + i];
            const start = i * perFrame;
            const frameBytes = bytes.subarray(start, start + perFrame);
            const visible = unpackPackedFrame(
              frameBytes,
              entry.resources.codedWidth,
              entry.resources.codedHeight,
              entry.sps.width,
              entry.sps.height,
            );
            frames.push({
              ...visible,
              frameIndex: baseFrameIndex + slot + i,
              isKeyframe: entry.parsed.isKeyframe,
            });
          }
        } finally {
          staging.unmap();
        }
      } finally {
        staging.destroy();
      }
      slot += count;
    }
    this.frameIndex = baseFrameIndex + slices.length;
    return frames;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.destroyResources();
    this.device.destroy();
  }
}
