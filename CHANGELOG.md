# Changelog

All notable changes to WVC are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## [0.1.0] — 2026-12-26

First public release of WVC: WebGPU/WGSL H.264/AVC codec, benchmark harness and interactive paper.

### Added

- **Codec core (`codec/`)**
  - Constrained Baseline (profile_idc 66) AVC encoder/decoder subset: SPS/PPS, IDR I frames with
    Intra_16x16 (Vertical/Horizontal/DC/Plane) and 8×8 chroma modes, P frames with P_L0_16x16
    inter prediction, constant QP slices, frame cropping (e.g. 1080-height padding), Annex B NAL
    emission with emulation-prevention escaping and RBSP trailing bits.
  - Normative-style integer 4×4 forward/inverse transform, Intra_16x16 luma DC 4×4 Hadamard,
    chroma 2×2 DC Hadamard, H.264 quantizer/chroma-QP tables, zig-zag scanning and CAVLC
    writing/reading (coeff_token, levels, total_zeros, run_before).
  - TypeScript CPU reference encoder/decoder (`codec/src/cpu/`) that emits bitstreams and pixels
    byte-identical to the WebGPU backend.
  - WebGPU encoder and decoder (`codec/src/gpu/`):
    - WGSL `me` kernel with parallel two-stage even-pixel motion search (coarse 4-px subsampled SAD,
      3×3 2-px refinement with full SAD).
    - WGSL `encode_p` / `encode_i` kernels: per-macroblock workgroups, parallel SSE mode search,
      block transforms in shared memory, workgroup-atomic CBP flags, inverse reconstruction, packed
      4-byte pixel storage (`array<atomic<u32>>`).
    - Anti-diagonal wavefront scheduling for Intra_16x16 (one compute pass per diagonal) and
      wavefront `decode_i`; flat per-macroblock `decode_p`.
    - Batched `encodeBatch()` and multi-slice `decode()` with 160 MiB readback staging to amortize
      WebGPU `mapAsync` latency; CPU parsing overlaps GPU reconstruction on decode.
  - Public API in `codec/mod.ts`: `createEncoder`, `createDecoder`, `hasWebGPU`, `WvcEncoder` /
    `WvcDecoder` (with `encodeBatch()` / batched multi-slice `decode()`), `CpuEncoder`/`CpuDecoder`,
    and quality metrics (PSNR-YUV, PSNR-Y, SSIM-Y, composite Quality). `GpuEncoder`/`GpuDecoder`
    live in `codec/src/gpu/`.
- **Tests (`codec/tests/`)**
  - CAVLC randomized and edge-case round-trips across nC classes and block sizes.
  - CPU round-trip, cropped 100×60 frames, QP extremes (0/12/40/51), GPU/CPU bit-exact parity and
    auto-backend selection.
  - FFmpeg libavcodec byte-for-byte interoperability tests for CPU and GPU streams (FFmpeg tests skip
    when `ffmpeg` is unavailable; GPU tests skip without a WebGPU adapter).
- **Benchmark harness (`benchmarks/`)**
  - Deterministic procedural I420 fixtures with global pan and three moving coloured objects,
    cached under `benchmarks/.cache/`.
  - Runners for WVC GPU, WVC CPU, x264 CLI, Cisco OpenH264 (`h264enc`) and every available FFmpeg
    H.264 encoder: `libx264` is published as the libavcodec row (FFmpeg has no native H.264
    encoder), `libx264rgb` encodes RGB 4:4:4, and hardware encoders (`h264_vaapi`, `h264_vulkan`,
    `h264_amf`, `h264_nvenc`, `h264_qsv`, `h264_v4l2m2m`, `h264_videotoolbox`, `h264_mf`) are
    discovered from `ffmpeg -encoders`, probed on a 2-frame 256×256 clip, and benchmarked when
    they initialize on the host; unavailable encoders are skipped and recorded in `meta.notes`.
    Native FFmpeg H.264 decoding, wall-clock encode/decode timing, and
    PSNR-YUV/SSIM-Y/composite quality apply to every row.
  - Published run at 720p/1080p/1440p/2160p (24/16/12/8 frames, QP 26, GOP 30) on Ryzen 7 5700X
    + Radeon RX 9070 XT + Deno 2.9.10 (working hardware encoders VAAPI, Vulkan and AMF; NVENC,
    QSV and V4L2 failed the host probe): x264 #1 at 98.68; VAAPI #2 (90.40); Vulkan #3 (85.69);
    OpenH264 #4 (83.99); libavcodec #5 (81.41); AMF #6 (75.48); libx264rgb #7 (56.50); WVC GPU #8
    (53.42, #1 quality at 96.62 AVG Quality); WVC CPU #9 (14.71). Results:
    `benchmarks/results/latest.json`.
- **Interactive paper (`paper/`)**
  - React + Vite app with KaTeX equations, Recharts throughput/bitrate bars by resolution and
    average-FPS-vs-quality scatter, and a live in-browser WebGPU/CPU encoder demo showing side-by-side
    source/decoded canvases, live FPS, latency, bitrate, PSNR, SSIM and Annex B bytes.
  - Codec Index methodology section with formulas, and a searchable, filterable, sortable table
    (row expansion reveals per-resolution stats). Conclusion follows the Codec Index, then 25
    references with links.
  - Button links to the open-source GitHub repository.
- **Project QoL and docs**
  - Deno tasks and scripts: `build`, `start`, `dev`, `lint`, `format`, `format:check`, `typecheck`,
    `validate`, `test`, `bench`, `doctor`, `clean`, `reinstall`, `codec:demo`.
  - Biome formatting/linting, Vite React build, static `Deno.serve` server.
  - GitHub Actions deployment workflow (`.github/workflows/deploy.yml`) builds the paper with Deno
    and publishes `paper/dist/` to GitHub Pages.
  - `LICENSE` (MIT, BanguDevClub), `README.md`, `AGENTS.md`, `CHANGELOG.md`,
    `CODE_OF_CONDUCT.md`, `CONTRIBUTING.md`, `SECURITY.md`.

### Known limitations

- Constrained Baseline subset only: no CABAC, B slices, weighted prediction, Intra_4x4/Intra_8x8,
  I_PCM, sub-16×16 partitions, fractional-pel interpolation, in-loop deblocking, multiple reference
  frames or interlace.
- WVC's decoder accepts streams using the implemented subset; arbitrary x264/OpenH264 streams are
  rejected with an explicit unsupported-feature error.
- Higher bitrate than x264/OpenH264 on the fixtures due to the simplified subset and motion search
  (bitrate is reported but not scored in the Codec Index).
- Synthetic fixtures, single-run wall-clock timings, and a single test machine; see README and
  paper Section 6.3.
