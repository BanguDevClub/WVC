/** Shapes shared with benchmarks/run.ts and the generated benchmark data. */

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

/** Consistent colour per codec across all charts and badges. */
export const CODEC_COLORS: Record<string, string> = {
  "wvc-gpu": "#4f46e5",
  "wvc-cpu": "#9333ea",
  x264: "#0284c7",
  libavcodec: "#059669",
  openh264: "#d97706",
  libx264rgb: "#0891b2",
  libopenh264: "#b45309",
  h264_vaapi: "#dc2626",
  h264_vulkan: "#db2777",
  h264_amf: "#ea580c",
  h264_nvenc: "#16a34a",
  h264_qsv: "#0d9488",
  h264_v4l2m2m: "#7c3aed",
  h264_videotoolbox: "#2563eb",
  h264_mf: "#a16207",
};

export const codecColor = (id: string): string => CODEC_COLORS[id] ?? "#64748b";
