# AGENTS.md — Working on WVC

Guidance for AI coding agents and new contributors. Read this before changing code.

## What this repo is

WVC is a WebGPU/WGSL H.264/AVC (Constrained Baseline subset) encoder/decoder, a deterministic
benchmark harness and an interactive React paper.

- `codec/` — codec implementation (TS + WGSL-in-TS templates), tests.
- `paper/` — Vite + React interactive paper; imports `codec/mod.ts` directly.
- `benchmarks/` — fixture generator, benchmark runners, published results.
- `scripts/` — Deno QoL commands; `deno.json` tasks call them.

## Commands (run from repository root)

| Task | Use |
| --- | --- |
| `deno task format` / `deno task format:check` | Biome format / verify. |
| `deno task lint` | Biome lint (must pass). |
| `deno task typecheck` | `deno check` across codec, tests, scripts, benchmarks, paper. |
| `deno task test` | Codec tests with `--unstable-webgpu`. |
| `deno task validate` | format check → lint → typecheck → tests → paper build. Run before finishing. |
| `deno task build` / `start` / `dev` | Paper production build / static serve / Vite dev. |
| `deno task bench` | Full benchmark; writes `benchmarks/results/latest.json` and `paper/src/data/`. |
| `deno task doctor` | Probe tools and WebGPU. |
| `deno task clean` / `reinstall` | Caches/build outputs / dependency reinstall. |
| `deno task codec:demo` | Small encode/decode/parity demo. |

Dependencies come from root `package.json` (pinned npm packages via Deno). After changing JS/TS/JSON,
run `deno task format && deno task lint && deno task typecheck`; before yielding run `deno task validate`.

## Non-negotiable codec invariants

1. **CPU/GPU bit-exactness.** `CpuEncoder` and `GpuEncoder` must emit byte-identical chunks;
   `CpuDecoder` and `GpuDecoder` must emit identical pixels. Tests in `codec/tests/codec.test.ts`
   assert this. Do not add float math to the codec path. WGSL and TS must use the same integer
   operations, shifts, rounding and tie-breaking (lowest SSE mode, lowest candidate index on ties).
2. **FFmpeg compatibility.** Streams must remain decodable by FFmpeg n9.1's native H.264 decoder
   byte-for-byte (`codec/tests/ffmpeg.test.ts`). If you change SPS/PPS/slice syntax, CAVLC tables,
   quantization or reconstruction, verify both the CPU and GPU paths against FFmpeg.
3. **Motion vectors are quarter-pel units.** WVC searches physical luma pixel offsets that are even
   and stores `mv = pixelOffset * 4` (so `mv % 8 === 0`). Luma displacement is `mv >> 2`; 4:2:0 chroma
   displacement is `mv >> 3`. Do not write pixel offsets directly into metadata.
4. **CAVLC level clamp.** Quantized levels are clamped to ±2000 so Baseline level prefixes stay valid.
   Keep this identical in `transform.ts` and `common.ts` WGSL.
5. **Levels buffer layout per macroblock (400 `i32`):** `0..255` = 16 luma blocks × 16 raster
   coefficients; `256..319` = 4 chroma-U blocks × 16; `320..383` = 4 chroma-V blocks × 16;
   `384..399` = Intra_16x16 luma DC levels in raster order. For Intra_16x16, luma block slot 0 is 0
   and AC levels live in slots 1..15; chroma blocks store their quantized DC level in slot 0.
6. **Metadata layout (8 `i32` per MB):** type (0 inter, 1 intra16), luma pred mode, chroma mode,
   coded-block-pattern, MV x, MV y, QP, spare.
7. **Block order.** Luma block index `b` follows the AVC scan-order grid:
   `BLOCK_ROW = [0,0,1,1,0,0,1,1,2,2,3,3,2,2,3,3]`, `BLOCK_COL = [0,1,0,1,2,3,2,3,0,1,0,1,2,3,2,3]`.
   `BLOCK_INDEX_AT` maps raster DC-grid positions back to block indices. CAVLC zig-zag is
   `[0,1,4,8,5,2,3,6,9,12,13,10,7,11,14,15]`.
8. **Chroma mode numbering differs from luma.** Luma: 0 Vertical, 1 Horizontal, 2 DC, 3 Plane.
   Chroma: 0 DC, 1 Horizontal, 2 Vertical, 3 Plane. Boundary macroblocks use DC (luma 2, chroma 0).
9. **Chroma DC prediction is per 4×4 quadrant** (not one DC for the whole 8×8); see
   `chromaDcSubblock` in both `prediction.ts` and the WGSL modules.

## WebGPU/WGSL traps already hit (do not regress)

- `meta` is a reserved keyword in WGSL. Use `metaBuf` for the metadata storage binding.
- Storage buffer binding used with `hasDynamicOffset` needs an explicit small `size` in the bind
  group (currently 4 bytes for the diagonal buffer); otherwise offsets >0 fail validation.
- The encoder `me`/`encode_p` bind group layout includes the read-only diagonal binding; pass `[0]`
  as the dynamic offset for non-wavefront dispatches.
- In the I-frame wavefront, each diagonal must be its own compute pass (`beginComputePass`/`end`),
  and intra neighbour loading must read the current reconstruction (`recF` via `loadCur*`), not the
  previous reference (`refF`). Earlier bugs came from both.
- Pixel writes use `atomicAnd` then `atomicOr` on packed 4-byte words. Never replace with a plain
  non-atomic read-modify-write.
- Shared/workgroup arrays and local arrays are fine in Deno's wgpu/naga, including dynamic indexing
  and array returns, but keep to constructs that already compile in `encode-wgsl.ts`/`decode-wgsl.ts`.

## Bitstream and parser notes

- Header order: `first_mb_in_slice`, `slice_type`, `pps_id`, 8-bit `frame_num`, `idr_pic_id` (IDR
  only), 8-bit `pic_order_cnt_lsb`, then P-only `num_ref_idx_active_override_flag` +
  `ref_pic_list_modification_flag_l0`, then `dec_ref_pic_marking`, `slice_qp_delta`, then
  `disable_deblocking_filter_idc=1`.
- SPS uses profile_idc 66 with constraint flags 0xC0, 8-bit `frame_num` and POC LSB
  (`log2_*_minus4 = 4`), `frame_mbs_only_flag=1`, `direct_8x8_inference_flag=1`, crop fields when
  needed. `parseSps` reads `mb_adaptive_frame_field_flag` only when `frame_mbs_only_flag==0`.
- Intra_16x16 `mb_type` = `1 + predMode + 4 * ((lumaCbp ? 3 : 0) + chromaCbp)`, where predMode 0..3
  is Vertical/Horizontal/DC/Plane and chromaCbp 0/1/2 encodes none/DC/DC+AC.
- CAVLC `total_zeros` and `run_before` tables are stored compactly (no row padding). Use
  `totalZerosRowOffset` and `runBeforeRowOffset`; do not index them with a flat `row * 16 + x`.
- The decoder intentionally rejects unsupported profiles/tools (CABAC, B slices, I_4x4, I_PCM,
  multiple refs, weighted prediction, interlaced, deblocking enabled). Keep error messages clear.

## Performance/design constraints

- Keep pixel-domain work on the GPU when the GPU backend is active. CPU work should stay limited to
  frame packing, headers, CAVLC, NAL framing, and batched readback consumption.
- GPU encoder: `encode(frame)` wraps `encodeBatch([frame])`. Batching stages 160 MiB max into one
  readback buffer and maps once. Do not add per-frame `mapAsync` calls in the batch path.
- GPU decoder `decode()` parses all slices in the chunk, queues them back-to-back so CPU parsing can
  overlap GPU reconstruction, and stages reconstructed frames into one readback (≤160 MiB per map).
- The CPU backend is the readable reference; optimize it only if parity and clarity are preserved.
- Benchmark fixtures (`benchmarks/fixtures.ts`) are deterministic and cached under
  `benchmarks/.cache/` (git-ignored). Changing fixture generation invalidates comparisons with prior
  result files; note it in `CHANGELOG.md`.
- After running `deno task bench`, commit `benchmarks/results/latest.json`,
  `paper/src/data/benchmark-results.json` and `paper/src/data/benchmark-results.ts` together. Do not
  hand-edit the generated data files; the paper imports the `.ts` file.

## Paper notes

- `paper/src/App.tsx` is the paper; `paper/src/components/` holds charts, table, KaTeX helper and the
  live encoder; CSS is `paper/src/styles.css`.
- Keep section order: … Benchmarks → Results → **Codec Index** → **Conclusion** → **References**.
- The Codec Index table reads the generated benchmark row shape (`CodecRow` in
  `paper/src/lib/benchmark-types.ts`); if you change the result schema, update
  `benchmarks/run.ts`, the paper types, charts and table together.
- KaTeX HTML is rendered via `dangerouslySetInnerHTML` in `Formula.tsx` (trusted, generated by
  KaTeX); the Biome rule is disabled intentionally in `biome.json`.
- Rebuild with `deno task build`. The live encoder imports `codec/mod.ts`; avoid adding Node-only
  imports to codec modules reachable from `mod.ts`.

## Definition of done

1. `deno task validate` passes (format, lint, typecheck, tests, paper build).
2. Any codec change keeps GPU/CPU parity and FFmpeg byte identity (tests cover both).
3. If benchmark data or schemas changed, the paper data is regenerated and the paper still builds.
4. Docs (`README.md`, `AGENTS.md`, `CHANGELOG.md`, `paper` text) are updated when user-visible
   behavior, commands, file layout or benchmark results change.
