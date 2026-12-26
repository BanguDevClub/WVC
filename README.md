# WVC

**WVC** is a WebGPU/WGSL implementation of the H.264/AVC codec (encoding and decoding), an
interactive technical paper, and a reproducible benchmark of AVC codec variants — WVC GPU/CPU, x264,
Cisco OpenH264 and every available FFmpeg H.264 encoder — from 720p to 2160p.

[Repository](https://github.com/BanguDevClub/WVC) · [Interactive paper](paper/) · [License](LICENSE) · MIT © 2026 BanguDevClub

---

## What is in this repository

| Folder | Purpose |
| --- | --- |
| `codec/` | The codec: WGSL encoder/decoder shaders, TypeScript CPU reference backend, bitstream/CAVLC/transform/parser modules, tests. |
| `paper/` | A React interactive paper with KaTeX equations, Recharts comparisons, a live in-browser encoder, and the searchable Codec Index table. |
| `benchmarks/` | Deterministic I420 fixture generator, benchmark harness for WVC GPU/CPU, x264, Cisco OpenH264 and all available FFmpeg H.264 encoders (libx264, libx264rgb and probed hardware paths), and published results. |
| `scripts/` | Quality-of-life commands (build, start, dev, lint, format, typecheck, validate, test, bench, doctor, clean, reinstall, codec demo). |
| `.github/workflows/` | GitHub Actions: build the paper with Deno and deploy it to GitHub Pages. |

## Highlights

- **Real AVC bitstreams.** WVC emits Constrained Baseline Annex B streams (profile_idc 66) with
  SPS/PPS/IDR/P-slice NAL units. FFmpeg's native `libavcodec` H.264 decoder reproduces WVC's decoded
  frames byte-for-byte.
- **Pixel work on the GPU, entropy on the CPU.** Prediction, mode search, motion estimation,
  integer transforms, quantization, reconstruction and inverse transforms are WGSL compute shaders.
  CAVLC and bitstream syntax remain on the CPU because they are inherently serial.
- **Bit-identical backends.** The TypeScript CPU backend follows the same integer arithmetic,
  orderings and tie-breaks as the GPU kernels. Tests assert byte-identical encoded chunks and decoded
  frames across backends, including cropped dimensions and QP extremes.
- **Parallelism designed for WebGPU.** Anti-diagonal wavefront compute passes for Intra_16x16,
  one workgroup per macroblock for P frames, two-stage parallel motion search, shared-memory block
  transforms, packed 4-byte pixels (`array<atomic<u32>>`), and batched readback staging.
- **Realtime paper demo.** The paper imports the codec modules and encodes/decodes a procedural scene
  in the browser, reporting FPS, PSNR-YUV, SSIM-Y, bitrate and the live Annex B chunk head.
- **Open-source benchmarks.** Same deterministic fixtures, same resolutions, QP 26, Baseline tools,
  native FFmpeg tools, a documented Codec Index, and interactive charts/table.

## Codec subset

WVC implements a useful **Constrained Baseline subset**:

| Implemented | Not implemented (by design) |
| --- | --- |
| Profile 66 (Constrained Baseline); SPS/PPS/IDR/non-IDR NAL units | CABAC, B slices, weighted prediction |
| 4:2:0, 8-bit, progressive, frame cropping | Interlaced / MBAFF coding |
| Intra_16x16 luma (Vertical, Horizontal, DC, Plane) and 8×8 chroma | Intra_4x4 / Intra_8x8, I_PCM, sub-16×16 partitions |
| P_L0_16x16 with integer-pel motion compensation | Fractional-pel interpolation filters |
| 4×4 integer transform, intra luma DC Hadamard, chroma 2×2 DC Hadamard | In-loop deblocking (explicitly disabled per slice) |
| Forward/inverse quantization, zig-zag scan, CAVLC coding | Multiple reference frames, long-term reference marking |
| Constant QP per slice, CAVLC bitstream emission/parsing | Rate-distortion optimization / rate control |

WVC motion vectors are searched on even luma pixel offsets and emitted in multiples of 8 quarter-pel
units, so luma (`MV >> 2`) and 4:2:0 chroma (`MV >> 3`) displacement are integer samples. This keeps
the GPU kernels simple and bit-exact while costing compression efficiency (visible in bitrate, not
in quality).

## Quick start

Requirements: [Deno](https://deno.com/) 2.9+ for the codec, paper and benchmarks; a WebGPU-capable
browser (Chrome/Edge with WebGPU) for the live paper encoder; `ffmpeg`, `x264` and `h264enc`
(Cisco OpenH264) for the full benchmark comparison. FFmpeg hardware encoders are optional: the harness
discovers them from `ffmpeg -encoders`, probes each one on the host, and skips unavailable ones.

```sh
deno task reinstall       # install pinned npm dependencies + Deno cache
deno task validate        # format check, lint, typecheck, tests, paper build
deno task start           # serve paper/dist at http://127.0.0.1:4173
deno task bench           # run the full benchmark and publish data to paper/
```

Deno's WebGPU support is enabled with `--unstable-webgpu`; all tasks that touch GPU code pass it
for you. For GPU-backed tests or benchmarks outside tasks, include the flag:

```sh
deno test -A --unstable-webgpu codec/tests
deno run -A --unstable-webgpu benchmarks/run.ts --resolutions=1080p
```

## QoL commands

All commands live in `scripts/` and are exposed as `deno task` entries:

| Task | Script | What it does |
| --- | --- | --- |
| `deno task build` | `scripts/build.ts` | Build the React paper with Vite into `paper/dist/`. |
| `deno task start` | `scripts/start.ts` | Build if needed, then serve `paper/dist/` with `Deno.serve` (default `127.0.0.1:4173`). |
| `deno task dev` | `scripts/dev.ts` | Start the Vite dev server for the paper. |
| `deno task lint` | `scripts/lint.ts` | Run Biome lint across the repository. |
| `deno task format` | `scripts/format.ts` | Format with Biome; `deno task format:check` checks without writing. |
| `deno task typecheck` | `scripts/typecheck.ts` | Type-check codec, tests, scripts, benchmarks and the React paper with `deno check`. |
| `deno task validate` | `scripts/validate.ts` | format check → lint → typecheck → tests → paper build. |
| `deno task test` | `scripts/test.ts` | Run the codec test suite with WebGPU enabled. |
| `deno task bench` | `scripts/bench.ts` | Run `benchmarks/run.ts` and update `paper/src/data/` results. |
| `deno task doctor` | `scripts/doctor.ts` | Probe Deno, FFmpeg, x264, OpenH264, dependencies and the WebGPU adapter. |
| `deno task clean` | `scripts/clean.ts` | Remove build outputs and caches (`paper/dist`, `benchmarks/.cache`, coverage…). |
| `deno task reinstall` | `scripts/reinstall.ts` | Remove dependencies/caches and reinstall with `deno install` + cache. |
| `deno task codec:demo` | `scripts/codec-demo.ts` | Encode/decode four synthetic frames and check GPU/CPU bitstream parity. |

## Using the codec

```ts
import {
  createDecoder,
  createEncoder,
  createYuvFrame,
  computeQualityMetrics,
} from "./codec/mod.ts";

const encoder = await createEncoder({
  width: 1280,
  height: 720,
  qp: 26,
  gopSize: 30,
  backend: "auto", // "gpu" or "cpu" also accepted
});
const decoder = await createDecoder({ backend: encoder.backend });

const frame = createYuvFrame(1280, 720); // fill y, u, v planes with I420 samples
const encoded = await encoder.encode(frame); // Annex B chunk: SPS+PPS+IDR or P slice
const [decoded] = await decoder.decode(encoded.data);
console.log(computeQualityMetrics(frame, decoded));

// For clips, batch API amortizes GPU readback:
// await encoder.encodeBatch(frames);
// await decoder.decode(allChunksConcatenated);

encoder.close();
decoder.close();
```

- `createEncoder({ backend: "auto" })` prefers WebGPU and falls back to CPU when no adapter exists.
- Pass `backend: "cpu" | "gpu" | "auto"` to select a backend explicitly. `CpuEncoder` and
  `CpuDecoder` are exported from `codec/mod.ts`; the WebGPU classes live in `codec/src/gpu/`.
- Input frames are planar I420 with even width/height. Non-macroblock-aligned dimensions (for example
  1080p height) are padded with edge replication and cropped via SPS frame cropping.

The public codec entry point is [`codec/mod.ts`](codec/mod.ts). The main modules:

- `codec/src/format.ts` — bit reader/writer, Exp-Golomb, RBSP/NAL, SPS/PPS.
- `codec/src/cavlc.ts` — CAVLC tables, residual block writer/reader.
- `codec/src/transform.ts` — integer transforms, Hadamard, quant/dequant, chroma QP mapping.
- `codec/src/prediction.ts` — Intra_16x16/chroma prediction and MV prediction helpers.
- `codec/src/parser.ts` — slice parser yielding coefficient and macroblock buffers.
- `codec/src/cpu/` — TypeScript reference encoder/decoder.
- `codec/src/gpu/` — WebGPU encoder/decoder classes, WGSL builders and shader modules.
- `codec/src/metrics.ts` — PSNR-YUV, PSNR-Y, SSIM-Y and composite quality.

## Benchmarks and Codec Index

The benchmark runs 720p, 1080p, 1440p and 2160p fixtures (24, 16, 12 and 8 frames, 30 fps source,
QP 26, GOP 30) through:

- **WVC GPU** — WebGPU backend (`encodeBatch` / batched `decode`)
- **WVC CPU** — TypeScript reference backend
- **x264** — native CLI, Baseline profile, QP 26
- **Cisco OpenH264** — `h264enc` CLI, rate control off, QP 26, complexity 0
- **FFmpeg H.264 encoders** — discovered at run time from `ffmpeg -encoders` and probed on a
  two-frame 256×256 clip. The `libx264` encoder is published as the **libavcodec** row (FFmpeg's
  libx264 wrapper, `preset medium`, Baseline, QP 26; FFmpeg 9.1 has no native H.264 encoder).
  `libx264rgb` encodes RGB 4:4:4 H.264 from I420. Every working hardware encoder is benchmarked too:
  `h264_vaapi` (Constrained Baseline, CQP QP 26, NV12 upload), `h264_vulkan` (CQP QP 26), `h264_amf`
  (CQP QP 26), and the NVENC/QSV/V4L2/VideoToolbox/Media Foundation paths when the host supports
  them. FFmpeg's native H.264 decoder validates all external streams.

Published run (`benchmarks/results/latest.json`, also embedded in the paper) on an AMD Ryzen 7 5700X
+ AMD Radeon RX 9070 XT (RADV), Deno 2.9.10, FFmpeg n9.1, x264 0.165 (working hardware encoders:
VAAPI, Vulkan and AMF; NVENC, QSV and V4L2 failed the host probe and are listed in `meta.notes`):

| Rank | Codec | AVG FPS | AVG Quality | Codec Index | AVG Bitrate |
| ---: | --- | ---: | ---: | ---: | ---: |
| #1 | x264 | 158.9 | 94.08 | 98.68 | 8.51 Mbps |
| #2 | VAAPI (FFmpeg h264_vaapi) | 142.2 | 88.21 | 90.40 | 17.60 Mbps |
| #3 | Vulkan (FFmpeg h264_vulkan) | 127.8 | 88.21 | 85.69 | 17.55 Mbps |
| #4 | Cisco OpenH264 | 114.1 | 94.89 | 83.99 | 11.76 Mbps |
| #5 | libavcodec (FFmpeg libx264 wrapper) | 108.1 | 94.08 | 81.41 | 8.51 Mbps |
| #6 | AMF (FFmpeg h264_amf) | 99.1 | 88.21 | 75.48 | 17.59 Mbps |
| #7 | libx264rgb (FFmpeg) | 66.6 | 73.53 | 56.50 | 18.44 Mbps |
| #8 | WVC GPU | 45.3 | 96.62 | 53.42 | 17.59 Mbps |
| #9 | WVC CPU | 3.4 | 96.62 | 14.71 | 17.59 Mbps |

(Exact numbers are in [`benchmarks/results/latest.json`](benchmarks/results/latest.json); the table
in the paper is generated from that file. Bitrate is reported for transparency but is not part of
the Codec Index.)

### Codec Index methodology

For each codec, per-resolution `FPS` is the encode throughput and `Quality` is a composite 0–100
score from decoded output against the source frames:

- `PSNR_YUV` is computed over all YUV 4:2:0 samples; `SSIM_Y` uses 8×8 luma block windows.
- `Quality_r = 100 · (0.5 · SSIM_Y,r + 0.5 · clamp((PSNR_YUV,r − 25) / 20, 0, 1))`.
- `AVG_FPS` is the geometric mean of the four per-resolution encode FPS values.
- `AVG_Quality` is the arithmetic mean of the four per-resolution Quality scores.
- `Codec Index = 100 · sqrt((AVG_FPS / max AVG_FPS) · (AVG_Quality / max AVG_Quality))`.

Higher is better. Codec Index is multiplicative in speed and quality (equal 50/50 weight in log
space), so a codec cannot hide a poor dimension behind a strong one. The paper's Codec Index table
can be searched, filtered by family/backend, sorted by every statistic, and expanded per resolution.

Run a subset while iterating (codec IDs include `wvc-gpu`, `wvc-cpu`, `x264`, `openh264`,
`libavcodec`, `libx264rgb` and discovered FFmpeg encoder names such as `h264_vaapi`):

```sh
deno run -A --unstable-webgpu benchmarks/run.ts --resolutions=720p,1080p --frames=8 --out=/tmp/wvc.json
deno run -A --unstable-webgpu benchmarks/run.ts --resolutions=720p --codecs=libavcodec,h264_vaapi --out=/tmp/wvc.json
```

Fixture generation is deterministic and cached in `benchmarks/.cache/`; use `--regenerate` to rebuild.
Publishing writes `benchmarks/results/latest.json`, `paper/src/data/benchmark-results.json` and
`paper/src/data/benchmark-results.ts`. The published run's hardware rows use CQP QP 26; their lower
PSNR/SSIM than x264/OpenH264 reflects the hardware quantizer mapping, and `libx264rgb`'s RGB 4:4:4
output is converted back to I420 for scoring.

## Interactive paper

`paper/` is a Vite + React app with:

- KaTeX equations for transforms, quantization, prediction, quality metrics and the Codec Index.
- Recharts comparison charts (throughput/bitrate by resolution, speed–quality scatter).
- A live encoder that imports the actual `codec/` modules and runs in the browser (WebGPU preferred,
  CPU fallback otherwise). It shows source vs decoded canvases and live FPS, latency, bitrate, PSNR,
  SSIM and Annex B bytes.
- The searchable/filterable/sortable Codec Index table with per-resolution expansion.
- A Conclusion followed by 25 primary-source and research references.

```sh
deno task build     # production build -> paper/dist
deno task start     # serve at http://127.0.0.1:4173
deno task dev       # Vite dev server at http://127.0.0.1:5173
```

The live demo needs WebGPU for the GPU backend; if no adapter is available it transparently uses the
bit-exact CPU backend. Headless Chromium often exposes `navigator.gpu` without an adapter; use a
regular Chrome/Edge window or Deno with `--unstable-webgpu` for GPU rendering/tests.

### Deployment

`.github/workflows/deploy.yml` builds the interactive paper with Deno and deploys `paper/dist/` to
GitHub Pages on every push to `main` (and on manual `workflow_dispatch`). In the repository settings,
set **Pages → Build and deployment → Source** to **GitHub Actions** once. The workflow passes the
Pages `base_path` to Vite (`--base`), so project pages (`https://<org>.github.io/<repo>/`) and custom
domains both work.

## Testing and verification

```sh
deno task test
```

- `codec/tests/cavlc.test.ts`: CAVLC block round-trips over all nC classes, block sizes and ±2000
  boundaries, plus scan-order helper inversions.
- `codec/tests/codec.test.ts`: CPU round-trip I/P frames, cropped 100×60 frames, QP extremes 0/12/40/51,
  and GPU/CPU bit-identical bitstreams and decoded frames (GPU tests skip if no WebGPU adapter).
- `codec/tests/ffmpeg.test.ts`: FFmpeg's native decoder must reproduce WVC CPU and GPU decoder output
  byte-for-byte; skipped if `ffmpeg` is unavailable.

`deno task validate` runs format check, Biome lint, `deno check` over 22 modules, the test suite, and
the Vite production build.

## Research basis

The paper cites the primary sources used to design WVC:

- ITU-T H.264 (V15, 08/2024); Wiegand et al., “Overview of the H.264/AVC Video Coding Standard”;
  Sullivan et al.; Richardson's H.264 book and transform notes; JM reference software.
- x264 (Merritt/Vanam rate control and ME, macroblock-tree), Cisco OpenH264, FFmpeg/libavcodec.
- WebGPU and WGSL W3C specifications.
- GPU video-coding research: CUDA H.264 encoder mapping, GPU RD motion estimation, GPU parallel
  video frameworks, CAVLCU and parallel CAVLC decoding, GHEVC; modern learning-based coding and
  ultra-low-latency surveys.

Full citations with links are in [`paper/src/references.ts`](paper/src/references.ts) and in the
References section of the paper.

## Limitations and next steps

- The codec is a Constrained Baseline subset, not a full H.264 implementation. It does not decode
  arbitrary x264/OpenH264 streams (CABAC, B slices, 4×4 intra, deblocking, fractional motion are
  unsupported).
- Compression efficiency is lower than x264/OpenH264 (no deblocking, integer-pel only, 16×16 only,
  two-stage ME, no rate-distortion optimization); average bitrate is roughly 2× x264 on the fixtures.
- Performance is readback and entropy bound at higher resolutions. Natural next steps: 16-bit
  packed readback or sparse coefficient streams, GPU-side compaction, multi-slice/multi-frame decode
  batching, fractional motion and deblocking, rate control, and a WebAssembly fallback.
- Benchmarks are single-run wall-clock measurements on one machine with a synthetic fixture; treat
  them as a reproducible snapshot, not a universal ranking.

## License

[MIT](LICENSE) © 2026 BanguDevClub.
