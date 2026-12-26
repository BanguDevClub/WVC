/** Bitstream interoperability: FFmpeg's libavcodec decoder must reproduce
 * WVC's CPU and GPU decoders byte-for-byte, including P frames and cropping. */

import { CpuDecoder, CpuEncoder, createYuvFrame, type YuvFrame } from "../mod.ts";
import { GpuDecoder } from "../src/gpu/gpu-decoder.ts";
import { GpuEncoder } from "../src/gpu/gpu-encoder.ts";
import { hasWebGPU } from "../mod.ts";
import { assertBytesEqual, assertEqual } from "./assert.ts";

async function ffmpegAvailable(): Promise<boolean> {
  try {
    const out = await new Deno.Command("ffmpeg", { args: ["-version"] }).output();
    return out.success;
  } catch {
    return false;
  }
}

async function ffmpegDecode(
  stream: Uint8Array,
  width: number,
  height: number,
): Promise<Uint8Array> {
  const dir = await Deno.makeTempDir({ prefix: "wvc-test-" });
  try {
    const input = `${dir}/in.264`;
    const output = `${dir}/out.yuv`;
    await Deno.writeFile(input, stream);
    const result = await new Deno.Command("ffmpeg", {
      args: [
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        input,
        "-f",
        "rawvideo",
        "-pix_fmt",
        "yuv420p",
        output,
      ],
    }).output();
    if (!result.success) {
      throw new Error(new TextDecoder().decode(result.stderr));
    }
    return await Deno.readFile(output);
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
}

function makeFrame(width: number, height: number, t: number): YuvFrame {
  const f = createYuvFrame(width, height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sx = (x + t * 2) % width;
      let v = 40 + ((sx * 2 + y) % 160);
      if (x > 15 + t * 3 && x < 45 + t * 3 && y > 15 + t && y < 40 + t) v += 50;
      if ((x + y + t) % 17 === 0) v -= 20;
      f.y[y * width + x] = Math.max(0, Math.min(255, v));
    }
  }
  const cw = width >> 1;
  const ch = height >> 1;
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      f.u[y * cw + x] = Math.max(0, Math.min(255, 90 + ((x + t) % 50)));
      f.v[y * cw + x] = Math.max(0, Math.min(255, 150 - ((y + t * 2) % 60)));
    }
  }
  return f;
}

function raw(frames: YuvFrame[]): Uint8Array {
  const total = frames.reduce((n, f) => n + f.y.length + f.u.length + f.v.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const f of frames) {
    out.set(f.y, off);
    off += f.y.length;
    out.set(f.u, off);
    off += f.u.length;
    out.set(f.v, off);
    off += f.v.length;
  }
  return out;
}

const ffmpegOk = await ffmpegAvailable();
const gpuOk = await hasWebGPU();

Deno.test({
  name: "interop: FFmpeg decodes WVC streams byte-identically (CPU backend, cropped dims)",
  ignore: !ffmpegOk,
  fn: async () => {
    const width = 100;
    const height = 60;
    const encoder = new CpuEncoder({ width, height, qp: 26, gopSize: 4, searchRadius: 8 });
    const decoder = new CpuDecoder();
    const chunks: Uint8Array[] = [];
    const decoded: YuvFrame[] = [];
    for (let t = 0; t < 9; t++) {
      const chunk = encoder.encode(makeFrame(width, height, t));
      chunks.push(chunk.data);
      decoded.push(...decoder.decode(chunk.data));
    }
    const stream = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let off = 0;
    for (const c of chunks) {
      stream.set(c, off);
      off += c.length;
    }
    const ffmpeg = await ffmpegDecode(stream, width, height);
    assertBytesEqual(ffmpeg, raw(decoded), "FFmpeg vs WVC CPU decoder");
  },
});

Deno.test({
  name: "interop: FFmpeg decodes WVC GPU streams byte-identically",
  ignore: !ffmpegOk || !gpuOk,
  fn: async () => {
    const width = 64;
    const height = 48;
    const encoder = await GpuEncoder.create({
      width,
      height,
      qp: 22,
      gopSize: 4,
      searchRadius: 4,
    });
    const decoder = await GpuDecoder.create();
    const chunks: Uint8Array[] = [];
    const decoded: YuvFrame[] = [];
    for (let t = 0; t < 8; t++) {
      const chunk = await encoder.encode(makeFrame(width, height, t));
      chunks.push(chunk.data);
      decoded.push(...(await decoder.decode(chunk.data)));
    }
    const stream = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
    let off = 0;
    for (const c of chunks) {
      stream.set(c, off);
      off += c.length;
    }
    const ffmpeg = await ffmpegDecode(stream, width, height);
    assertEqual(decoded.length, 8, "GPU decoder frame count");
    assertBytesEqual(ffmpeg, raw(decoded), "FFmpeg vs WVC GPU decoder");
    encoder.close();
    decoder.close();
  },
});
