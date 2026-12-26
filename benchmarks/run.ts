/**
 * WVC benchmark harness.
 *
 * Runs WVC, x264, Cisco OpenH264 and every available FFmpeg H.264/AVC encoder
 * at 720p, 1080p, 1440p and 2160p on the same deterministic I420 fixtures:
 *   - WVC WebGPU backend (WGSL compute, batched readback)
 *   - WVC CPU backend (TypeScript reference)
 *   - x264 (native CLI, Baseline, QP 26)
 *   - FFmpeg H.264 encoders discovered from `ffmpeg -encoders` and probed on
 *     the host: libx264 (published as the libavcodec row), libx264rgb and every
 *     working hardware encoder (VAAPI, Vulkan, AMF, NVENC, QSV, V4L2, ...)
 *   - Cisco OpenH264 (h264enc CLI, Baseline, QP 26)
 *
 * Run: deno run -A --unstable-webgpu benchmarks/run.ts
 */

import { join } from "node:path";
import { computeQualityMetrics, type DecodedFrame, type YuvFrame } from "../codec/mod.ts";
import { CpuDecoder } from "../codec/src/cpu/cpu-decoder.ts";
import { CpuEncoder } from "../codec/src/cpu/cpu-encoder.ts";
import { GpuDecoder } from "../codec/src/gpu/gpu-decoder.ts";
import { GpuEncoder } from "../codec/src/gpu/gpu-encoder.ts";
import {
  BENCHMARK_FPS,
  BENCHMARK_GOP,
  BENCHMARK_QP,
  ensureFixture,
  RESOLUTIONS,
  type FixtureInfo,
  type ResolutionSpec,
} from "./fixtures.ts";

export interface ResolutionResult {
  name: string;
  width: number;
  height: number;
  frames: number;
  encodeMs: number;
  encodeFps: number;
  decodeMs: number;
  decodeFps: number;
  bytes: number;
  bitrateMbps: number;
  psnrYuv: number;
  psnrY: number;
  ssimY: number;
  quality: number;
}

export interface CodecRow {
  id: string;
  name: string;
  backend: string;
  shortName: string;
  kind: "wvc" | "external";
  perResolution: Record<string, ResolutionResult>;
  avgFps: number;
  avgQuality: number;
  avgPsnrYuv: number;
  avgSsimY: number;
  avgBitrateMbps: number;
  codecIndex: number;
  rank: number;
  notes: string;
}

export interface BenchmarkResults {
  meta: {
    title: string;
    generatedAt: string;
    host: {
      platform: string;
      arch: string;
      cpu: string;
      cores: number;
      gpu: string;
      deno: string;
      ffmpeg: string;
      x264: string;
      openh264: string;
    };
    qp: number;
    gop: number;
    fps: number;
    resolutions: { name: string; width: number; height: number; frames: number }[];
    indexFormula: string;
    qualityFormula: string;
    notes: string[];
  };
  rows: CodecRow[];
}

interface CodecSpec {
  id: string;
  name: string;
  backend: string;
  shortName: string;
  kind: "wvc" | "external";
  notes: string;
}

interface FfmpegEncoder {
  encoder: string;
  inputArgs?: string[];
  outputFilter?: string;
  codecArgs?: string[];
}

const CODECS: CodecSpec[] = [
  {
    id: "wvc-gpu",
    name: "WVC",
    backend: "WebGPU / WGSL",
    shortName: "WVC GPU",
    kind: "wvc",
    notes:
      "WVC Constrained Baseline subset: Intra16x16 + P_L0_16x16, CAVLC, no deblocking; GPU compute + batched readback.",
  },
  {
    id: "wvc-cpu",
    name: "WVC",
    backend: "CPU / TypeScript",
    shortName: "WVC CPU",
    kind: "wvc",
    notes: "Bit-identical CPU reference backend of WVC.",
  },
  {
    id: "x264",
    name: "x264",
    backend: "x264 CLI · baseline",
    shortName: "x264",
    kind: "external",
    notes: "x264 CLI, --profile baseline --qp 26 --keyint 30, bframes 0, ref 1, threads auto.",
  },
  {
    id: "openh264",
    name: "Cisco OpenH264",
    backend: "h264enc CLI · baseline",
    shortName: "OpenH264",
    kind: "external",
    notes:
      "h264enc (OpenH264 2.7.0), rate control off, QP 26, intra period 30, complexity 0, threads auto.",
  },
];

const benchDir = import.meta.dirname ?? ".";
const resultsRoot = join(benchDir, "results");
const scratchRoot = join(benchDir, ".cache", "results");

async function listFfmpegH264Encoders(): Promise<string[]> {
  const { text, success } = await commandOutput("ffmpeg", ["-hide_banner", "-encoders"]);
  if (!success) return [];
  const names: string[] = [];
  for (const line of text.split("\n")) {
    const match = line.match(/^\s*\S+\s+(\S+)\s+.*\(codec h264\)\s*$/);
    if (match && !names.includes(match[1])) names.push(match[1]);
  }
  return names;
}

async function findVaapiDevice(): Promise<string | null> {
  try {
    const names: string[] = [];
    for await (const entry of Deno.readDir("/dev/dri")) {
      if (/^renderD\d+$/.test(entry.name)) names.push(entry.name);
    }
    names.sort((a, b) => Number(a.slice(7)) - Number(b.slice(7)));
    return names.length > 0 ? `/dev/dri/${names[0]}` : null;
  } catch {
    return null;
  }
}

function h264EncoderDefinition(
  encoder: string,
  vaapiDevice: string | null,
): { spec: CodecSpec; ffmpeg: FfmpegEncoder } {
  const qp = String(BENCHMARK_QP);
  const gop = String(BENCHMARK_GOP);
  const hardwareSpec = (
    shortName: string,
    backend: string,
    notes: string,
    ffmpeg: FfmpegEncoder,
  ): { spec: CodecSpec; ffmpeg: FfmpegEncoder } => ({
    spec: {
      id: encoder,
      name: `FFmpeg ${encoder}`,
      backend,
      shortName,
      kind: "external",
      notes,
    },
    ffmpeg,
  });

  switch (encoder) {
    case "libx264":
      return {
        spec: {
          id: "libavcodec",
          name: "libavcodec",
          backend: "FFmpeg · libx264 wrapper",
          shortName: "libavcodec",
          kind: "external",
          notes:
            "libavcodec has no native H.264 encoder; this row measures FFmpeg's libavcodec libx264 encode path (-c:v libx264, preset medium, baseline, QP 26) plus libavcodec's native H.264 decoder for evaluation.",
        },
        ffmpeg: {
          encoder,
          codecArgs: [
            "-preset",
            "medium",
            "-profile:v",
            "baseline",
            "-qp",
            qp,
            "-g",
            gop,
            "-keyint_min",
            gop,
            "-sc_threshold",
            "0",
            "-bf",
            "0",
            "-refs",
            "1",
            "-threads",
            "0",
          ],
        },
      };
    case "libx264rgb":
      return hardwareSpec(
        "libx264rgb",
        "FFmpeg · libx264rgb (RGB 4:4:4)",
        `FFmpeg libx264rgb: I420 converted to bgr24 and encoded as RGB 4:4:4 H.264, preset medium, QP ${BENCHMARK_QP}, GOP ${BENCHMARK_GOP}, no B frames.`,
        {
          encoder,
          outputFilter: "format=bgr24",
          codecArgs: [
            "-preset",
            "medium",
            "-qp",
            qp,
            "-g",
            gop,
            "-keyint_min",
            gop,
            "-sc_threshold",
            "0",
            "-bf",
            "0",
            "-refs",
            "1",
            "-threads",
            "0",
          ],
        },
      );
    case "libopenh264":
      return hardwareSpec(
        "FF libopenh264",
        "FFmpeg · libopenh264 wrapper",
        `FFmpeg libopenh264: Baseline, GOP ${BENCHMARK_GOP}, no B frames; OpenH264 encoder defaults for rate control.`,
        {
          encoder,
          codecArgs: ["-profile:v", "baseline", "-g", gop, "-bf", "0"],
        },
      );
    case "h264_vaapi":
      return hardwareSpec(
        "VAAPI",
        "FFmpeg · h264_vaapi (VAAPI hardware)",
        `FFmpeg h264_vaapi${vaapiDevice ? ` on ${vaapiDevice}` : ""}: Constrained Baseline, CQP QP ${BENCHMARK_QP}, GOP ${BENCHMARK_GOP}, no B frames; NV12 uploaded to VAAPI.`,
        {
          encoder,
          inputArgs: vaapiDevice
            ? ["-vaapi_device", vaapiDevice]
            : ["-init_hw_device", "vaapi=va", "-filter_hw_device", "va"],
          outputFilter: "format=nv12,hwupload",
          codecArgs: [
            "-profile:v",
            "constrained_baseline",
            "-rc_mode",
            "CQP",
            "-qp",
            qp,
            "-g",
            gop,
            "-bf",
            "0",
          ],
        },
      );
    case "h264_vulkan":
      return hardwareSpec(
        "Vulkan",
        "FFmpeg · h264_vulkan (Vulkan hardware)",
        `FFmpeg h264_vulkan on Vulkan device 0: Baseline, CQP QP ${BENCHMARK_QP}, GOP ${BENCHMARK_GOP}, no B frames; NV12 uploaded to Vulkan.`,
        {
          encoder,
          inputArgs: ["-init_hw_device", "vulkan=vk:0", "-filter_hw_device", "vk"],
          outputFilter: "format=nv12,hwupload",
          codecArgs: ["-profile:v", "66", "-rc_mode", "cqp", "-qp", qp, "-g", gop, "-bf", "0"],
        },
      );
    case "h264_amf":
      return hardwareSpec(
        "AMF",
        "FFmpeg · h264_amf (AMD AMF hardware)",
        `FFmpeg h264_amf: Constrained Baseline, CQP QP ${BENCHMARK_QP} on I/P/B, GOP ${BENCHMARK_GOP}, no B frames, transcoding usage.`,
        {
          encoder,
          codecArgs: [
            "-usage",
            "transcoding",
            "-profile:v",
            "constrained_baseline",
            "-rc",
            "cqp",
            "-qp_i",
            qp,
            "-qp_p",
            qp,
            "-qp_b",
            qp,
            "-g",
            gop,
            "-bf",
            "0",
          ],
        },
      );
    case "h264_nvenc":
      return hardwareSpec(
        "NVENC",
        "FFmpeg · h264_nvenc (NVIDIA NVENC hardware)",
        `FFmpeg h264_nvenc: Baseline, constant QP ${BENCHMARK_QP}, GOP ${BENCHMARK_GOP}, no B frames, preset p4, tune hq.`,
        {
          encoder,
          codecArgs: [
            "-preset",
            "p4",
            "-tune",
            "hq",
            "-profile:v",
            "baseline",
            "-rc",
            "constqp",
            "-qp",
            qp,
            "-g",
            gop,
            "-bf",
            "0",
          ],
        },
      );
    case "h264_qsv":
      return hardwareSpec(
        "QSV",
        "FFmpeg · h264_qsv (Intel Quick Sync hardware)",
        `FFmpeg h264_qsv: Baseline, global quality ${BENCHMARK_QP}, GOP ${BENCHMARK_GOP}, no B frames, preset medium.`,
        {
          encoder,
          codecArgs: [
            "-preset",
            "medium",
            "-profile:v",
            "baseline",
            "-global_quality",
            qp,
            "-g",
            gop,
            "-bf",
            "0",
          ],
        },
      );
    case "h264_v4l2m2m":
      return hardwareSpec(
        "V4L2 M2M",
        "FFmpeg · h264_v4l2m2m (V4L2 hardware)",
        `FFmpeg h264_v4l2m2m: V4L2 mem2mem hardware encoder, GOP ${BENCHMARK_GOP}, no B frames; portable QP/profile controls are not exposed by this wrapper.`,
        {
          encoder,
          codecArgs: ["-g", gop, "-bf", "0"],
        },
      );
    case "h264_videotoolbox":
      return hardwareSpec(
        "VideoToolbox",
        "FFmpeg · h264_videotoolbox (Apple hardware)",
        `FFmpeg h264_videotoolbox: Baseline, GOP ${BENCHMARK_GOP}, no B frames, software fallback allowed; VideoToolbox does not expose constant QP, so encoder defaults apply.`,
        {
          encoder,
          codecArgs: ["-profile:v", "baseline", "-g", gop, "-bf", "0", "-allow_sw", "1"],
        },
      );
    case "h264_mf":
      return hardwareSpec(
        "MediaFoundation",
        "FFmpeg · h264_mf (Media Foundation hardware)",
        `FFmpeg h264_mf: Media Foundation hardware encoder, Baseline, GOP ${BENCHMARK_GOP}, no B frames; rate control defaults.`,
        {
          encoder,
          codecArgs: ["-profile:v", "baseline", "-g", gop, "-bf", "0"],
        },
      );
    default:
      return hardwareSpec(
        encoder,
        `FFmpeg · ${encoder}`,
        `FFmpeg ${encoder}: discovered H.264 encoder configured with GOP ${BENCHMARK_GOP} and no B frames; encoder defaults for other controls.`,
        {
          encoder,
          codecArgs: ["-g", gop, "-bf", "0"],
        },
      );
  }
}

function ffmpegInputArgs(
  config: FfmpegEncoder,
  input: string,
  width: number,
  height: number,
  fps: number,
  frames: number,
): string[] {
  return [
    ...(config.inputArgs ?? []),
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-f",
    "rawvideo",
    "-pix_fmt",
    "yuv420p",
    "-s",
    `${width}x${height}`,
    "-r",
    String(fps),
    "-i",
    input,
    "-frames:v",
    String(frames),
    ...(config.outputFilter ? ["-vf", config.outputFilter] : []),
    "-c:v",
    config.encoder,
    ...(config.codecArgs ?? []),
  ];
}

async function probeFfmpegEncoder(
  config: FfmpegEncoder,
  probePath: string,
): Promise<{ ok: boolean; error: string }> {
  const args = [...ffmpegInputArgs(config, probePath, 256, 256, 30, 2), "-f", "null", "-"];
  try {
    const out = await new Deno.Command("ffmpeg", {
      args,
      stdout: "piped",
      stderr: "piped",
    }).output();
    if (out.success) return { ok: true, error: "" };
    const decoder = new TextDecoder();
    const text = `${decoder.decode(out.stderr)}\n${decoder.decode(out.stdout)}`;
    const lines = text
      .split("\n")
      .map((line) => line.trim().replace(/^\[[^\]]+\]\s*/, ""))
      .filter(
        (line) =>
          line.length > 0 &&
          !/^(Error while opening encoder|Error sending frames|Task finished|Terminating thread|Could not open encoder|Nothing was written)/i.test(
            line,
          ),
      );
    const informative = lines.find((line) =>
      /error|cannot|could not|failed|unable|unknown|invalid|not supported|no such|missing/i.test(
        line,
      ),
    );
    return { ok: false, error: informative ?? lines.at(-1) ?? `exit ${out.code}` };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function discoverFfmpegCodecs(): Promise<{
  entries: { spec: CodecSpec; ffmpeg: FfmpegEncoder }[];
  skipped: { id: string; encoder: string; reason: string }[];
}> {
  const encoders = await listFfmpegH264Encoders();
  if (encoders.length === 0) return { entries: [], skipped: [] };
  const probePath = join(scratchRoot, "probe_256x256_2f.yuv");
  const probeFrame = (256 * 256 * 3) / 2;
  const probeData = new Uint8Array(probeFrame * 2);
  probeData.fill(128);
  await Deno.writeFile(probePath, probeData);
  const vaapiDevice = await findVaapiDevice();
  const entries: { spec: CodecSpec; ffmpeg: FfmpegEncoder }[] = [];
  const skipped: { id: string; encoder: string; reason: string }[] = [];
  for (const encoder of encoders) {
    const definition = h264EncoderDefinition(encoder, vaapiDevice);
    const probe = await probeFfmpegEncoder(definition.ffmpeg, probePath);
    if (probe.ok) entries.push(definition);
    else skipped.push({ id: definition.spec.id, encoder, reason: probe.error });
  }
  return { entries, skipped };
}

function parseArgs(): {
  resolutions: ResolutionSpec[];
  codecs?: string[];
  outPath: string;
  regenerate: boolean;
  framesOverride?: number;
} {
  const resolutions = [...RESOLUTIONS];
  let codecs: string[] | undefined;
  let outPath = join(resultsRoot, "latest.json");
  let regenerate = false;
  let framesOverride: number | undefined;
  for (const arg of Deno.args) {
    if (arg.startsWith("--resolutions=")) {
      const wanted = new Set(arg.slice("--resolutions=".length).split(","));
      const picked = RESOLUTIONS.filter((r) => wanted.has(r.name));
      if (picked.length === 0) throw new Error(`No known resolutions in ${arg}`);
      resolutions.splice(0, resolutions.length, ...picked);
    } else if (arg.startsWith("--codecs=")) {
      codecs = arg.slice("--codecs=".length).split(",");
    } else if (arg.startsWith("--out=")) {
      outPath = arg.slice("--out=".length);
    } else if (arg === "--regenerate") {
      regenerate = true;
    } else if (arg.startsWith("--frames=")) {
      framesOverride = Number(arg.slice("--frames=".length));
    }
  }
  return { resolutions, codecs, outPath, regenerate, framesOverride };
}

async function commandOutput(
  command: string,
  args: string[],
): Promise<{ text: string; success: boolean }> {
  try {
    const out = await new Deno.Command(command, { args }).output();
    const text = new TextDecoder().decode(out.stdout) + new TextDecoder().decode(out.stderr);
    return { text, success: out.success };
  } catch {
    return { text: "", success: false };
  }
}

async function collectHostInfo(): Promise<BenchmarkResults["meta"]["host"]> {
  let cpu = "unknown";
  try {
    const info = await Deno.readTextFile("/proc/cpuinfo");
    const match = info.match(/model name\s*:\s*(.+)/);
    if (match) cpu = match[1].trim();
  } catch {
    // non-Linux host: leave unknown
  }
  let gpu = "WebGPU unavailable";
  try {
    const adapter = await navigator.gpu?.requestAdapter();
    if (adapter) {
      const info = (adapter as GPUAdapter & { info?: GPUAdapterInfo }).info;
      gpu = info
        ? [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(" ")
        : "WebGPU adapter";
    }
  } catch {
    // keep fallback
  }
  const deno = `Deno ${Deno.version.deno} (V8 ${Deno.version.v8}, TypeScript ${Deno.version.typescript})`;
  const ffmpeg =
    (await commandOutput("ffmpeg", ["-version"])).text.split("\n")[0]?.trim() ?? "unavailable";
  const x264Info = await commandOutput("x264", ["--version"]);
  const x264 = x264Info.text.split("\n")[0]?.trim() ?? "unavailable";
  const openh264 = "Cisco OpenH264 2.7.0 (h264enc)";
  return {
    platform: `${Deno.build.os} ${Deno.osRelease()}`,
    arch: Deno.build.arch,
    cpu,
    cores: navigator.hardwareConcurrency,
    gpu,
    deno,
    ffmpeg,
    x264,
    openh264,
  };
}

function framesFromFixture(fixture: FixtureInfo, data: Uint8Array): YuvFrame[] {
  const { width: w, height: h, frames: n } = fixture;
  const fs = (w * h * 3) / 2;
  const cw = w >> 1;
  const ch = h >> 1;
  const frames: YuvFrame[] = [];
  for (let t = 0; t < n; t++) {
    const base = t * fs;
    frames.push({
      width: w,
      height: h,
      y: data.subarray(base, base + w * h),
      u: data.subarray(base + w * h, base + w * h + cw * ch),
      v: data.subarray(base + w * h + cw * ch, base + fs),
    });
  }
  return frames;
}

function joinChunks(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

interface Measurement {
  encodeMs: number;
  decodeMs: number;
  bytes: number;
  decoded: YuvFrame[];
}

async function runWvc(
  id: "wvc-gpu" | "wvc-cpu",
  fixture: FixtureInfo,
  frames: YuvFrame[],
): Promise<Measurement> {
  const { width, height } = fixture;
  const options = {
    width,
    height,
    qp: BENCHMARK_QP,
    gopSize: BENCHMARK_GOP,
    searchRadius: 8,
  };
  let chunks: { data: Uint8Array }[];
  let encodeMs: number;
  if (id === "wvc-gpu") {
    const t0 = performance.now();
    const encoder = await GpuEncoder.create(options);
    chunks = await encoder.encodeBatch(frames);
    encodeMs = performance.now() - t0;
    encoder.close();
  } else {
    const t0 = performance.now();
    const encoder = new CpuEncoder(options);
    chunks = encoder.encodeBatch(frames);
    encodeMs = performance.now() - t0;
  }
  const stream = joinChunks(chunks.map((c) => c.data));
  const bytes = stream.length;
  let decoded: YuvFrame[];
  let decodeMs: number;
  if (id === "wvc-gpu") {
    const t1 = performance.now();
    const decoder = await GpuDecoder.create();
    const out = await decoder.decode(stream);
    decodeMs = performance.now() - t1;
    decoder.close();
    decoded = out;
  } else {
    const t1 = performance.now();
    const decoder = new CpuDecoder();
    const out = decoder.decode(stream);
    decodeMs = performance.now() - t1;
    decoded = out;
  }
  return { encodeMs, decodeMs, bytes, decoded };
}

async function runCli(command: string, args: string[]): Promise<{ ms: number; output: string }> {
  const t0 = performance.now();
  const result = await new Deno.Command(command, { args }).output();
  const ms = performance.now() - t0;
  const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
  if (!result.success) {
    throw new Error(`${command} ${args.join(" ")} failed:\n${output}`);
  }
  return { ms, output };
}

async function runExternal(
  id: string,
  fixture: FixtureInfo,
  frames: YuvFrame[],
  ffmpeg?: FfmpegEncoder,
): Promise<Measurement> {
  const { width, height, frames: n, fps, path: input } = fixture;
  const stem = `${id}_${fixture.name}`;
  const bitstream = join(scratchRoot, `${stem}.264`);
  const decodedPath = join(scratchRoot, `${stem}.yuv`);
  let encodeMs: number;
  if (id === "x264") {
    const r = await runCli("x264", [
      "--profile",
      "baseline",
      "--qp",
      String(BENCHMARK_QP),
      "--keyint",
      String(BENCHMARK_GOP),
      "--min-keyint",
      String(BENCHMARK_GOP),
      "--scenecut",
      "0",
      "--bframes",
      "0",
      "--ref",
      "1",
      "--threads",
      "0",
      "--no-progress",
      "--quiet",
      "-o",
      bitstream,
      input,
      "--input-res",
      `${width}x${height}`,
      "--fps",
      String(fps),
      "--frames",
      String(n),
    ]);
    encodeMs = r.ms;
  } else if (id === "openh264") {
    const r = await runCli("h264enc", [
      "-org",
      input,
      "-bf",
      bitstream,
      "-sw",
      String(width),
      "-sh",
      String(height),
      "-frin",
      String(fps),
      "-frms",
      String(n),
      "-rc",
      "-1",
      "-lqp",
      String(BENCHMARK_QP),
      "-iper",
      String(BENCHMARK_GOP),
      "-numl",
      "1",
      "-dw",
      "0",
      String(width),
      "-dh",
      "0",
      String(height),
      "-frout",
      "0",
      String(fps),
      "-ltarb",
      "0",
      "2000",
      "-lqp",
      "0",
      String(BENCHMARK_QP),
      "-cabac",
      "0",
      "-complexity",
      "0",
      "-threadIdc",
      "0",
    ]);
    encodeMs = r.ms;
  } else if (ffmpeg) {
    const r = await runCli("ffmpeg", [
      ...ffmpegInputArgs(ffmpeg, input, width, height, fps, n),
      "-f",
      "h264",
      bitstream,
    ]);
    encodeMs = r.ms;
  } else {
    throw new Error(`Unknown external codec ${id}`);
  }

  const bytes = (await Deno.stat(bitstream)).size;
  // Decode with FFmpeg's native libavcodec H.264 decoder.
  const decodeRun = await runCli("ffmpeg", [
    "-hide_banner",
    "-loglevel",
    "error",
    "-y",
    "-i",
    bitstream,
    "-f",
    "rawvideo",
    "-pix_fmt",
    "yuv420p",
    decodedPath,
  ]);
  const raw = await Deno.readFile(decodedPath);
  const fs = (width * height * 3) / 2;
  if (raw.length !== fs * n) {
    throw new Error(
      `${id} decoded ${raw.length} bytes, expected ${fs * n} (${n} frames of ${width}x${height})`,
    );
  }
  const decoded: YuvFrame[] = [];
  for (let t = 0; t < n; t++) {
    const base = t * fs;
    const cw = width >> 1;
    const ch = height >> 1;
    decoded.push({
      width,
      height,
      y: raw.subarray(base, base + width * height),
      u: raw.subarray(base + width * height, base + width * height + cw * ch),
      v: raw.subarray(base + width * height + cw * ch, base + fs),
    });
  }
  return { encodeMs, decodeMs: decodeRun.ms, bytes, decoded };
}

function evaluateQuality(
  frames: YuvFrame[],
  decoded: YuvFrame[],
): {
  psnrYuv: number;
  psnrY: number;
  ssimY: number;
  quality: number;
} {
  if (decoded.length !== frames.length) {
    throw new Error(`Decoder returned ${decoded.length} frames, expected ${frames.length}`);
  }
  let psnrYuv = 0;
  let psnrY = 0;
  let ssimY = 0;
  let quality = 0;
  for (let i = 0; i < frames.length; i++) {
    const m = computeQualityMetrics(frames[i], decoded[i]);
    psnrYuv += m.psnrYuv;
    psnrY += m.psnrY;
    ssimY += m.ssimY;
    quality += m.quality;
  }
  const n = frames.length;
  return { psnrYuv: psnrYuv / n, psnrY: psnrY / n, ssimY: ssimY / n, quality: quality / n };
}

function geometricMean(values: number[]): number {
  return Math.exp(values.reduce((sum, v) => sum + Math.log(v), 0) / values.length);
}

async function main(): Promise<void> {
  const opts = parseArgs();
  await Deno.mkdir(resultsRoot, { recursive: true });
  await Deno.mkdir(scratchRoot, { recursive: true });
  const host = await collectHostInfo();
  const specs = opts.resolutions;
  const discovery = await discoverFfmpegCodecs();
  if (discovery.skipped.length > 0) {
    console.log(
      `Skipped unavailable FFmpeg encoders: ${discovery.skipped
        .map((entry) => `${entry.encoder} (${entry.reason})`)
        .join("; ")}`,
    );
  }
  const allSpecs: CodecSpec[] = [...CODECS, ...discovery.entries.map((entry) => entry.spec)];
  const ffmpegRuns = new Map(
    discovery.entries.map((entry) => [entry.spec.id, entry.ffmpeg] as const),
  );
  let codecSpecs: CodecSpec[];
  if (opts.codecs) {
    codecSpecs = [];
    for (const id of opts.codecs) {
      const spec = allSpecs.find((codec) => codec.id === id);
      if (!spec) {
        const skipped = discovery.skipped.find((entry) => entry.id === id);
        if (skipped) {
          throw new Error(`FFmpeg encoder ${skipped.encoder} is unavailable: ${skipped.reason}`);
        }
        throw new Error(`Unknown codec ${id}`);
      }
      codecSpecs.push(spec);
    }
  } else {
    codecSpecs = allSpecs;
  }

  const rows: CodecRow[] = codecSpecs.map((spec) => ({
    ...spec,
    perResolution: {},
    avgFps: 0,
    avgQuality: 0,
    avgPsnrYuv: 0,
    avgSsimY: 0,
    avgBitrateMbps: 0,
    codecIndex: 0,
    rank: 0,
  }));

  for (const spec of specs) {
    const fixtureSpec: ResolutionSpec = {
      ...spec,
      frames: opts.framesOverride ?? spec.frames,
    };
    const fixture = await ensureFixture(fixtureSpec, { regenerate: opts.regenerate });
    const raw = await Deno.readFile(fixture.path);
    const frames = framesFromFixture(fixture, raw);
    for (let c = 0; c < rows.length; c++) {
      const codec = codecSpecs[c];
      const started = performance.now();
      const measured =
        codec.kind === "wvc"
          ? await runWvc(codec.id as "wvc-gpu" | "wvc-cpu", fixture, frames)
          : await runExternal(codec.id, fixture, frames, ffmpegRuns.get(codec.id));
      const quality = evaluateQuality(frames, measured.decoded);
      const durationSec = fixture.frames / fixture.fps;
      const result: ResolutionResult = {
        name: fixture.name,
        width: fixture.width,
        height: fixture.height,
        frames: fixture.frames,
        encodeMs: measured.encodeMs,
        encodeFps: fixture.frames / (measured.encodeMs / 1000),
        decodeMs: measured.decodeMs,
        decodeFps: fixture.frames / (measured.decodeMs / 1000),
        bytes: measured.bytes,
        bitrateMbps: (measured.bytes * 8) / durationSec / 1e6,
        ...quality,
      };
      rows[c].perResolution[fixture.name] = result;
      console.log(
        `${fixture.name.padEnd(5)} ${codec.id.padEnd(10)} enc ${result.encodeFps.toFixed(1).padStart(7)} fps  dec ${result.decodeFps.toFixed(1).padStart(6)} fps  ${result.bitrateMbps.toFixed(2).padStart(6)} Mbps  PSNR ${quality.psnrYuv.toFixed(2)}  SSIM ${quality.ssimY.toFixed(4)} Q ${quality.quality.toFixed(2)}  (${((performance.now() - started) / 1000).toFixed(1)}s)`,
      );
    }
  }

  for (const row of rows) {
    const entries = specs.map((s) => row.perResolution[s.name]).filter(Boolean);
    if (entries.length === 0) continue;
    row.avgFps = geometricMean(entries.map((e) => e.encodeFps));
    row.avgQuality = entries.reduce((s, e) => s + e.quality, 0) / entries.length;
    row.avgPsnrYuv = entries.reduce((s, e) => s + e.psnrYuv, 0) / entries.length;
    row.avgSsimY = entries.reduce((s, e) => s + e.ssimY, 0) / entries.length;
    row.avgBitrateMbps = entries.reduce((s, e) => s + e.bitrateMbps, 0) / entries.length;
  }
  const maxFps = Math.max(...rows.map((r) => r.avgFps));
  const maxQuality = Math.max(...rows.map((r) => r.avgQuality));
  for (const row of rows) {
    row.codecIndex = 100 * Math.sqrt((row.avgFps / maxFps) * (row.avgQuality / maxQuality));
  }
  const ranked = [...rows].sort((a, b) => b.codecIndex - a.codecIndex || b.avgFps - a.avgFps);
  ranked.forEach((row, index) => {
    row.rank = index + 1;
  });

  const results: BenchmarkResults = {
    meta: {
      title: "WVC — WebGPU/WGSL AVC codec benchmark",
      generatedAt: new Date().toISOString(),
      host,
      qp: BENCHMARK_QP,
      gop: BENCHMARK_GOP,
      fps: BENCHMARK_FPS,
      resolutions: specs.map((s) => ({
        name: s.name,
        width: s.width,
        height: s.height,
        frames: opts.framesOverride ?? s.frames,
      })),
      indexFormula:
        "Codec Index = 100 * sqrt((AVG_FPS / max AVG_FPS) * (AVG_Quality / max AVG_Quality)); AVG_FPS = geometric mean of per-resolution encode FPS; AVG_Quality = arithmetic mean of per-resolution Quality.",
      qualityFormula:
        "Quality = 100 * (0.5 * SSIM_Y + 0.5 * clamp((PSNR_YUV - 25) / 20, 0, 1)); PSNR_YUV is over all YUV 4:2:0 samples, SSIM_Y uses 8x8 luma block windows.",
      notes: [
        "WVC implements a Constrained Baseline subset: Intra16x16, P_L0_16x16, CAVLC, integer-pel (even-pixel) motion compensation, deblocking disabled.",
        "All codecs run near QP 26 with a 30-frame GOP where the encoder exposes those controls; WVC, x264, OpenH264 and FFmpeg software/hardware encoders use QP 26 where supported.",
        "libavcodec has no native H.264 encoder in FFmpeg 9.1; the libavcodec row measures FFmpeg's libx264 encode path and libavcodec's native H.264 decoder is used to decode all external codecs.",
        `FFmpeg H.264 encoders are discovered from \`ffmpeg -encoders\` and probed on a 2-frame 256x256 clip; every working encoder is benchmarked${
          discovery.skipped.length > 0
            ? ` (unavailable on this host: ${discovery.skipped.map((entry) => entry.encoder).join(", ")})`
            : ""
        }.`,
        "Quality is measured against the original fixtures after decode; timings are single-run wall clock on the host above. Hardware encoder timings include NV12 upload and any software fallback selected by FFmpeg.",
      ],
    },
    rows,
  };
  const text = JSON.stringify(results, null, 2);
  await Deno.writeTextFile(opts.outPath, text + "\n");
  // Publish the same data to the interactive paper.
  const paperData = join(benchDir, "..", "paper", "src", "data", "benchmark-results.json");
  const paperTs = join(benchDir, "..", "paper", "src", "data", "benchmark-results.ts");
  await Deno.writeTextFile(paperData, text + "\n");
  await Deno.writeTextFile(
    paperTs,
    `// Generated by benchmarks/run.ts on ${results.meta.generatedAt}. Do not edit by hand.\n` +
      `const benchmarkResults = ${text};\n\nexport default benchmarkResults;\n`,
  );
  console.log(`\nWrote ${opts.outPath}, ${paperData} and ${paperTs}`);
  for (const row of ranked) {
    console.log(
      `#${row.rank} ${row.shortName.padEnd(10)} index ${row.codecIndex.toFixed(2).padStart(6)}  AVG FPS ${row.avgFps.toFixed(1).padStart(7)}  AVG Quality ${row.avgQuality.toFixed(2)}`,
    );
  }
}

if (import.meta.main) {
  await main();
}
