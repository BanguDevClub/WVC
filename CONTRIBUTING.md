# Contributing to WVC

Thanks for helping improve WVC. This project values correctness and reproducibility over cleverness.

## Ground rules

- Be respectful and follow the [Code of Conduct](CODE_OF_CONDUCT.md).
- Open an issue for significant design changes (bitstream syntax, codec subset, benchmark schema,
  Codec Index formula) before sending a large pull request.
- Keep changes focused; avoid drive-by refactors unrelated to the issue.
- By contributing, you agree that your contributions are licensed under the repository's MIT License.

## Development setup

Requirements: Deno 2.9+, a WebGPU-capable environment for GPU tests/benchmarks, and (for the full
benchmark) FFmpeg, x264 and Cisco OpenH264's `h264enc` binary.

```sh
deno task doctor      # check toolchain and WebGPU adapter
deno task reinstall   # install pinned npm dependencies and cache modules
deno task test        # codec tests with --unstable-webgpu
deno task dev         # paper dev server at http://127.0.0.1:5173
```

## Codec contribution rules

1. **Preserve bit-exactness.** The CPU reference backend and the WebGPU backend must produce
   byte-identical encoded chunks and identical decoded pixels. If you add an algorithm, implement it
   in both places with identical integer arithmetic, ordering and tie-breaking, and keep the parity
   tests green.
2. **Preserve FFmpeg compatibility.** Any bitstream change must still be decoded byte-for-byte by
   FFmpeg's native H.264 decoder (`codec/tests/ffmpeg.test.ts`). If you extend the supported subset
   (e.g. deblocking, fractional motion), add tests that exercise both WVC decoders and FFmpeg.
3. **Integer math only in the codec path.** WGSL and TypeScript must not rely on float rounding.
   Quantized levels are clamped to ±2000. Document any new syntax or buffer layout in `AGENTS.md`.
4. **Keep the CPU/GPU split.** Pixel-domain operations belong in WGSL when the GPU backend is active;
   serial bitstream work (CAVLC, headers, NAL framing) belongs in TypeScript.
5. **WebGPU pitfalls.** Read `AGENTS.md` before touching WGSL: reserved identifiers, dynamic binding
   sizes, wavefront pass barriers, current-reconstruction reads and atomic pixel writes have all
   caused bugs before.

## Checks you must run

```sh
deno task format
deno task lint
deno task typecheck
deno task test
deno task validate     # runs format:check, lint, typecheck, tests and the paper build
```

GPU tests are skipped automatically when Deno has no WebGPU adapter; run them on a WebGPU-capable
machine before merging kernel changes. FFmpeg interoperability tests skip if `ffmpeg` is missing.

## Paper and benchmark changes

- After changing `benchmarks/run.ts`, fixtures, codecs or quality metrics, rerun `deno task bench`.
  Commit `benchmarks/results/latest.json`, `paper/src/data/benchmark-results.json` and the generated
  `paper/src/data/benchmark-results.ts` together. Do not hand-edit the generated files.
- The paper's section order is fixed by the project brief: Benchmarks → Results → Codec Index →
  Conclusion → References. Keep it.
- If you change the result schema, update `benchmarks/run.ts`, `paper/src/lib/benchmark-types.ts`,
  the charts and the Codec Index table together.
- Rebuild the paper (`deno task build`) and verify interactive behavior (live encoder start/pause,
  chart resolution/metric toggles, search/filter/sort and row expansion) before opening a PR.

## Commit and pull request guidelines

- Use clear imperative commit subjects, e.g. `codec: keep intra references in GPU wavefront` or
  `paper: add per-resolution expansion to Codec Index`.
- Separate codec, benchmark data, and paper/docs changes when practical.
- PR description: what changed, why, tests run, and any benchmark or compatibility impact. Include
  before/after parity notes for kernel or bitstream changes.
- Do not include generated caches (`benchmarks/.cache`, `node_modules`, `paper/dist`).

## Reporting bugs

Include the command, input dimensions/QP, backend (GPU/CPU), expected vs actual output, and whether
FFmpeg agrees with WVC's decoder. For security-sensitive reports, follow [SECURITY.md](SECURITY.md)
instead of opening a public issue.
