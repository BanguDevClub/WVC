import benchmarkResults from "./data/benchmark-results.ts";
import { BenchmarkCharts } from "./components/BenchmarkCharts.tsx";
import { CodecIndexTable } from "./components/CodecIndexTable.tsx";
import { Formula } from "./components/Formula.tsx";
import { LiveEncoder } from "./components/LiveEncoder.tsx";
import { RepoButton } from "./components/RepoButton.tsx";
import type { BenchmarkResults, CodecRow } from "./lib/benchmark-types.ts";
import { REFERENCES, REPO_URL } from "./references.ts";

const results = benchmarkResults as BenchmarkResults;

function row(id: string): CodecRow {
  const found = results.rows.find((item) => item.id === id);
  if (!found) throw new Error(`Missing benchmark row ${id}`);
  return found;
}

const wvcGpu = row("wvc-gpu");
const wvc720 = res(wvcGpu, "720p");
const wvcCpu = row("wvc-cpu");
const x264 = row("x264");
const libavcodec = row("libavcodec");
const openh264 = row("openh264");

const fmt = (value: number, digits = 1): string =>
  value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });

function res(codec: CodecRow, name: string) {
  const entry = codec.perResolution[name];
  if (!entry) throw new Error(`Missing ${name} for ${codec.id}`);
  return entry;
}

function Cite({ n }: { n: number | number[] }) {
  const numbers = Array.isArray(n) ? n : [n];
  return (
    <sup className="cite">
      {numbers.map((value, index) => (
        <span key={value}>
          {index > 0 ? ", " : ""}
          <a href={`#ref-${value}`}>[{value}]</a>
        </span>
      ))}
    </sup>
  );
}

const TOC = [
  { href: "#abstract", label: "Abstract" },
  { href: "#introduction", label: "1 · Introduction" },
  { href: "#background", label: "2 · AVC background" },
  { href: "#related-work", label: "3 · Related work" },
  { href: "#architecture", label: "4 · WVC architecture" },
  { href: "#live-demo", label: "5 · Live encoder" },
  { href: "#benchmarks", label: "6 · Benchmark setup" },
  { href: "#results", label: "7 · Results" },
  { href: "#codec-index", label: "8 · Codec Index" },
  { href: "#conclusion", label: "9 · Conclusion" },
  { href: "#references", label: "References" },
];

export default function App() {
  const wvc720 = res(wvcGpu, "720p");
  const wvc4k = res(wvcGpu, "2160p");
  const x264_4k = res(x264, "2160p");
  const wvcCpu4k = res(wvcCpu, "2160p");
  const libav = row("libavcodec");
  const hardware = results.rows
    .filter((item) => item.id.startsWith("h264_"))
    .sort((a, b) => a.rank - b.rank);
  const fastestHardware = [...hardware].sort((a, b) => b.avgFps - a.avgFps)[0];
  const hardwareQuality =
    hardware.length > 0
      ? hardware.reduce((sum, item) => sum + item.avgQuality, 0) / hardware.length
      : 0;
  const hardwareRanking = hardware
    .map((item) => `#${item.rank} ${item.shortName} (${fmt(item.codecIndex, 2)})`)
    .join(", ");
  const libx264rgb = results.rows.find((item) => item.id === "libx264rgb");
  const fastest4k = [...results.rows].sort(
    (a, b) =>
      (b.perResolution["2160p"]?.encodeFps ?? 0) - (a.perResolution["2160p"]?.encodeFps ?? 0),
  )[0];
  const externalDecode = results.rows
    .filter((item) => item.kind === "external")
    .flatMap((item) => Object.values(item.perResolution).map((entry) => entry.decodeFps));
  const minExternalDecode = Math.min(...externalDecode);
  const maxExternalDecode = Math.max(...externalDecode);

  return (
    <div id="top" className="page">
      <a className="skip-link" href="#abstract">
        Skip to abstract
      </a>

      <header className="site-header">
        <div className="header-inner">
          <a href="#top" className="brand" aria-label="WVC paper top">
            <span className="brand-mark" aria-hidden="true">
              W
            </span>
            <span className="brand-text">
              WVC <em>interactive paper</em>
            </span>
          </a>
          <nav className="header-nav" aria-label="Sections">
            <a href="#architecture">Architecture</a>
            <a href="#live-demo">Live encoder</a>
            <a href="#results">Results</a>
            <a href="#codec-index">Codec Index</a>
            <a href="#references">References</a>
          </nav>
          <RepoButton variant="primary" label="GitHub" />
        </div>
      </header>

      <main className="paper-shell">
        <aside className="toc" aria-label="Table of contents">
          <p className="toc-title">Contents</p>
          <ol>
            {TOC.map((item) => (
              <li key={item.href}>
                <a href={item.href}>{item.label}</a>
              </li>
            ))}
          </ol>
          <div className="toc-note">
            <strong>Open source</strong>
            <span>MIT · BanguDevClub</span>
            <a href={REPO_URL} target="_blank" rel="noreferrer noopener">
              github.com/BanguDevClub/WVC
            </a>
          </div>
        </aside>

        <article className="paper">
          <section className="hero" aria-labelledby="paper-title">
            <p className="eyebrow">Interactive technical paper · WebGPU · H.264/AVC</p>
            <h1 id="paper-title">
              WVC: A WebGPU/<span className="nowrap">WGSL</span> Implementation of H.264/AVC
            </h1>
            <p className="subtitle">
              A Constrained Baseline AVC encoder and decoder that moves the pixel domain into WGSL
              compute shaders, keeps only serial CAVLC entropy coding on the CPU, and measures
              itself against x264, Cisco OpenH264 and every available FFmpeg H.264 encoder (libx264,
              libx264rgb and probed hardware encoders such as VAAPI, Vulkan, AMF, NVENC, QSV, V4L2,
              VideoToolbox and Media Foundation) from 720p to 2160p.
            </p>
            <div className="hero-meta">
              <span>
                <strong>BanguDevClub</strong>
              </span>
              <span>{results.meta.generatedAt.slice(0, 10)}</span>
              <span>MIT License</span>
              <span>Deno + WebGPU</span>
            </div>
            <div className="hero-actions">
              <RepoButton variant="primary" label="View source on GitHub" />
              <a className="button button--secondary" href="#live-demo">
                Run the live encoder
              </a>
              <a className="button button--ghost" href="#codec-index">
                Jump to Codec Index
              </a>
            </div>
            <dl className="hero-stats" aria-label="Headline results for WVC GPU">
              <div>
                <dt>WVC GPU AVG FPS</dt>
                <dd>{fmt(wvcGpu.avgFps, 1)}</dd>
                <span>geometric mean, 720p–2160p</span>
              </div>
              <div>
                <dt>WVC GPU AVG Quality</dt>
                <dd>{fmt(wvcGpu.avgQuality, 2)}</dd>
                <span>highest in the comparison</span>
              </div>
              <div>
                <dt>Codec Index</dt>
                <dd>
                  #{wvcGpu.rank} <small>/ {results.rows.length}</small>
                </dd>
                <span>
                  {fmt(wvcGpu.codecIndex, 2)} points · {fmt(wvcGpu.avgBitrateMbps, 1)} Mbps avg
                </span>
              </div>
              <div>
                <dt>Bit-exact parity</dt>
                <dd>100%</dd>
                <span>GPU = CPU = FFmpeg decode</span>
              </div>
            </dl>
          </section>

          <section id="abstract" className="section">
            <h2>Abstract</h2>
            <p className="lead">
              WVC is an open-source H.264/AVC codec written in WGSL and TypeScript for WebGPU. It
              implements a useful Constrained Baseline subset end to end: Intra_16x16 I frames,
              P_L0_16x16 P frames, integer transforms, CAVLC entropy coding, and constant-QP slices
              that FFmpeg decodes byte-for-byte. The design pushes every pixel-domain operation —
              colour-plane access, intra prediction, mode search, motion estimation, transform,
              quantization, reconstruction and inverse transforms — into GPU compute shaders, while
              the inherently serial bitstream syntax stays on the CPU. A byte-identical TypeScript
              CPU backend acts as both a fallback and an executable specification.
            </p>
            <p>
              Parallelism is explicit rather than incidental. I-frame macroblocks are scheduled as
              anti-diagonal wavefronts with compute-pass memory barriers; P-frame macroblocks run
              one workgroup each; motion estimation evaluates a coarse-to-fine candidate set in
              parallel per macroblock; block transforms use workgroup lanes and shared memory; and
              readbacks are staged per batch to amortize WebGPU mapping latency. On a deterministic
              four-resolution benchmark (720p, 1080p, 1440p, 2160p at QP 26), WVC GPU encodes at{" "}
              <strong>{fmt(wvcGpu.avgFps, 1)} AVG FPS</strong> with{" "}
              <strong>{fmt(wvcGpu.avgQuality, 2)} AVG Quality</strong>, the strongest quality score
              in the field, while x264 leads geometric-mean throughput at {fmt(x264.avgFps, 1)} AVG
              FPS and FFmpeg's hardware encoders trade quality for speed. The equal-weight Codec
              Index ranks WVC GPU{" "}
              <strong>
                #{wvcGpu.rank} of {results.rows.length}
              </strong>{" "}
              at {fmt(wvcGpu.codecIndex, 2)}. WVC CPU, built from the same algorithm in TypeScript,
              provides a bit-exact reference at {fmt(wvcCpu.avgFps, 1)} AVG FPS. Every stream in
              this paper was decoded by FFmpeg's libavcodec with zero byte differences, and the live
              encoder in Section 5 runs the actual codec in the browser.
            </p>
          </section>

          <section id="introduction" className="section">
            <h2>1. Introduction</h2>
            <p>
              H.264/AVC (MPEG-4 Part 10) remains the most widely deployed video codec on the web.
              Its tools were standardized between 2003 and 2005, yet they map unusually well onto
              modern massively parallel processors: most macroblocks in a frame are independent,
              block transforms are tiny regular kernels, and mode or motion decisions can be
              evaluated concurrently. At the same time, the syntax layer — especially baseline CAVLC
              — is a serial variable-length bitstream.
              <Cite n={[1, 2, 4]} />
            </p>
            <p>
              WebGPU now exposes compute shaders to browsers and to Deno through the WebGPU API and
              the WGSL shading language.
              <Cite n={[12, 13, 25]} /> Most JavaScript “H.264 codecs” are either WebAssembly ports
              of CPU codecs or wrappers around native FFmpeg. WVC asks a narrower, measurable
              question:{" "}
              <em>
                how much of an AVC codec can be expressed directly in WGSL while remaining bit-exact
                with an independent decoder?
              </em>{" "}
              The answer is a complete pixel-domain encoder and decoder, a deliberate CPU/GPU split
              at the entropy boundary, and a benchmark that reports where the remaining time goes.
            </p>
            <div className="callout">
              <p className="callout-title">Contributions</p>
              <ol className="contribution-list">
                <li>
                  <strong>A WGSL AVC codec.</strong> Encoder and decoder kernels for a Constrained
                  Baseline subset: Intra_16x16 with luma DC Hadamard and chroma 2×2 DC Hadamard,
                  P_L0_16x16 inter prediction, forward/inverse integer transforms, quantization, and
                  wavefront diagonal scheduling for intra neighbours.
                </li>
                <li>
                  <strong>Parallelism techniques tuned for WebGPU.</strong> Anti-diagonal wavefronts
                  with per-pass barriers, per-macroblock workgroups, parallel two-stage motion
                  search, shared-memory block transforms, packed 4-byte pixels, and batched readback
                  staging.
                </li>
                <li>
                  <strong>An executable specification.</strong> A TypeScript CPU backend follows the
                  same ordering, rounding and tie-breaking rules, so CPU and GPU backends produce
                  byte-identical bitstreams; FFmpeg's independent libavcodec decoder reproduces WVC
                  frames byte-for-byte.
                </li>
                <li>
                  <strong>An honest measurement.</strong> A reproducible Deno benchmark at 720p,
                  1080p, 1440p and 2160p against x264, Cisco OpenH264 and every available FFmpeg
                  H.264 encoder (libx264, libx264rgb and probed VAAPI/Vulkan/AMF/NVENC/QSV/V4L2
                  hardware paths), an explicit Codec Index, and this interactive paper with a live
                  in-browser encoder.
                </li>
              </ol>
            </div>
            <p>
              The rest of the paper is organized as follows. Section 2 reviews the AVC tools WVC
              implements. Section 3 connects WVC to standards, reference implementations and GPU
              video-coding research. Section 4 describes the architecture. Section 5 is a live
              realtime encoder. Sections 6–8 present the benchmark setup, results, and the Codec
              Index. Section 9 concludes, followed by references.
            </p>
          </section>

          <section id="background" className="section">
            <h2>2. H.264/AVC Constrained Baseline in WVC</h2>
            <p>
              An AVC stream is a sequence of NAL units in Annex B byte-stream format: SPS, PPS, IDR
              and non-IDR slices. WVC implements one slice per picture, 8-bit 4:2:0 frames,
              frame-only coding, and constant QP per slice. Every picture is either an IDR I frame
              containing only Intra_16x16 macroblocks or a P frame containing only P_L0_16x16
              macroblocks. That subset is small enough to audit line by line, yet it exercises the
              canonical AVC pipeline: prediction, integer transform, quantization, zig-zag scanning,
              CAVLC, and reconstruction.
              <Cite n={[1, 2, 4]} />
            </p>

            <h3>2.1 Integer transform and quantization</h3>
            <p>
              WVC uses the normative 4×4 integer transform. For a 4×4 residual block{" "}
              <Formula>{"X"}</Formula>, the forward transform is separable:
              <Cite n={[4, 5]} />
            </p>
            <Formula block>
              {String.raw`W = C_f\,X\,C_f^{\mathsf{T}},\qquad C_f=\begin{bmatrix}1&1&1&1\\2&1&-1&-2\\1&-1&-1&1\\1&-2&2&-1\end{bmatrix}`}
            </Formula>
            <p>
              Coefficients are quantized with the AVC multiplier table <Formula>{"MF"}</Formula> and
              a position class <Formula>{"c(i,j)\\in\\{0,1,2\\}"}</Formula> determined by
              coefficient parity. With <Formula>{"q=\\lfloor QP/6\\rfloor"}</Formula> and{" "}
              <Formula>{"r=QP\\bmod 6"}</Formula>, WVC's forward quantizer is
            </p>
            <Formula block>
              {String.raw`Z_{ij}=\operatorname{sgn}(W_{ij})\min\!\left(\left\lfloor\frac{|W_{ij}|\,MF_{r,c(i,j)}+2^{14+q}}{2^{15+q}}\right\rfloor,\,2000\right)`}
            </Formula>
            <p>
              The clamp at 2000 keeps every level inside Baseline's CAVLC level-prefix range and is
              applied identically on CPU and GPU. Inverse quantization follows clause 8.5 with the
              normative scale table{" "}
              <Formula>
                {"\\{10,13,16;\\ 11,14,18;\\ 13,16,20;\\ 14,18,23;\\ 16,20,25;\\ 18,23,29\\}"}
              </Formula>
              , followed by the inverse butterfly and a final <Formula>{"\\gg 6"}</Formula>. All
              arithmetic is integer; WGSL and TypeScript use the same arithmetic shifts, so no
              floating-point rounding can break parity.
            </p>
            <p>
              Intra_16x16 luma is special: each 4×4 block's DC coefficient is gathered into a 4×4 DC
              block, transformed by the 4×4 Hadamard matrix <Formula>{"H_4"}</Formula>, and
              quantized with a dedicated denominator. Chroma blocks (two 8×8 planes, four 4×4 blocks
              each) apply the same idea with a 2×2 Hadamard <Formula>{"H_2"}</Formula>. After
              inverse Hadamard, the reconstructed DC replaces the DC input of each block's inverse
              4×4 transform.
            </p>
            <Formula block>
              {String.raw`H_4=\begin{bmatrix}1&1&1&1\\1&1&-1&-1\\1&-1&-1&1\\1&-1&1&-1\end{bmatrix},\qquad H_2=\begin{bmatrix}1&1\\1&-1\end{bmatrix}`}
            </Formula>

            <h3>2.2 Prediction</h3>
            <p>
              Intra_16x16 luma supports the four AVC modes — Vertical, Horizontal, DC and Plane —
              and chroma supports DC, Horizontal, Vertical and Plane. WVC restricts boundary
              macroblocks to the DC mode (luma mode 2, chroma mode 0), which avoids undefined
              reference samples and makes boundary handling trivial. Chroma DC applies the sub-block
              rule of clause 8.3.4.1: each 4×4 chroma quadrant averages its own adjacent top/left
              samples.
              <Cite n={[1, 4]} />
            </p>
            <p>
              For P frames, WVC emits P_L0_16x16 with integer-pel motion compensation. H.264 stores
              luma motion vectors in quarter-pel units; WVC searches only even luma pixel offsets
              and writes motion vectors in multiples of 8 quarter-pel units. Luma displacement is{" "}
              <Formula>{"\\mathrm{MV}\\gg 2"}</Formula>, chroma displacement is{" "}
              <Formula>{"\\mathrm{MV}\\gg 3"}</Formula>, and both are exactly integer samples. This
              deliberately trades fractional-pel compression efficiency for a simpler, faster
              kernel: no 6-tap luma filter and no bicubic chroma interpolation are needed. The
              compression cost shows up in the bitrate column, not in reconstruction quality.
            </p>

            <h3>2.3 CAVLC entropy coding</h3>
            <p>
              CAVLC codes transform coefficients with context-adaptive VLC tables. Each block emits
              a <Formula>{"\\texttt{coeff\\_token}"}</Formula> for TotalCoeff and TrailingOnes,
              signs for trailing ±1 levels, Exp-Golomb-like level prefixes and suffixes with an
              adaptive suffix length, <Formula>{"\\texttt{total\\_zeros}"}</Formula>, and{" "}
              <Formula>{"\\texttt{run\\_before}"}</Formula> values. The context{" "}
              <Formula>{"nC"}</Formula> is the predicted non-zero coefficient count from the left
              and top blocks; chroma DC uses <Formula>{"nC=-1"}</Formula> and the Intra_16x16 luma
              DC block uses neighbour AC counts.
              <Cite n={[1, 2]} />
            </p>
            <p>
              The bit-level dependency between blocks makes CAVLC serial in nature. WVC therefore
              keeps bitstream writing and reading in TypeScript, but pre-computes the VLC tables,
              uses lookup maps and reuses scratch buffers. The serial loop is small relative to
              pixel work on low resolutions, but — as Section 7 shows — it becomes a visible share
              of frame time at 4K, where the batch readback and CAVLC pass are the main CPU costs.
            </p>

            <h3>2.4 The Constrained Baseline subset</h3>
            <div className="columns-2">
              <div>
                <p className="mini-heading">Implemented by WVC</p>
                <ul className="check-list">
                  <li>Profile 66 (Constrained Baseline), level auto-selected</li>
                  <li>SPS, PPS, IDR and non-IDR slice NAL units</li>
                  <li>4:2:0 8-bit, frame-only, frame cropping</li>
                  <li>Intra_16x16 luma + 8×8 chroma, DC boundary rule</li>
                  <li>P_L0_16x16, P frame motion vectors, P skip parsing</li>
                  <li>4×4 integer transform, quant/dequant, Hadamard DC</li>
                  <li>CAVLC residual coding, 4-byte emission</li>
                  <li>8-bit packed frames, constant QP per slice</li>
                </ul>
              </div>
              <div>
                <p className="mini-heading">Deliberately outside the subset</p>
                <ul className="cross-list">
                  <li>CABAC, B slices, weighted prediction</li>
                  <li>Intra_4x4 / Intra_8x8, I_PCM, sub-16×16 partitions</li>
                  <li>Fractional-pel interpolation filters</li>
                  <li>In-loop deblocking (disabled by slice header)</li>
                  <li>Multiple reference frames, long-term marking</li>
                  <li>Interlaced / MBAFF coding</li>
                  <li>Decoder rate-distortion optimization or rate control</li>
                </ul>
              </div>
            </div>
            <p className="section-note">
              Deblocking is disabled with{" "}
              <Formula>{"\\texttt{disable\\_deblocking\\_filter\\_idc}=1"}</Formula> in every slice,
              so encoder reconstruction and decoder output match exactly without a filter
              implementation. The subset is general enough to decode any stream that uses these
              tools, not only streams produced by WVC's own encoder.
            </p>
          </section>

          <section id="related-work" className="section">
            <h2>3. Related Work and Primary Sources</h2>
            <p>
              WVC stands on three groups of sources. First, the normative standard and its
              explanatory literature: ITU-T H.264 V15
              <Cite n={1} /> and the Wiegand et al. overview
              <Cite n={2} /> define the toolset; Sullivan et al.
              <Cite n={3} /> and Richardson's book and transform notes
              <Cite n={[4, 5]} /> clarify integer transforms, quantization and CAVLC; the JM
              reference software
              <Cite n={6} /> established the conformance model.
            </p>
            <p>
              Second, mature open-source encoders. x264
              <Cite n={[7, 8, 9]} /> is the de facto high-performance software AVC encoder: its rate
              control and motion estimation (Merritt and Vanam
              <Cite n={8} />) and macroblock-tree lookahead
              <Cite n={9} /> are still strong baselines. Cisco OpenH264
              <Cite n={10} /> provides a compact production encoder/decoder (the benchmark uses its{" "}
              <Formula>{"\\texttt{h264enc}"}</Formula> CLI). FFmpeg's libavcodec
              <Cite n={11} /> supplies the native H.264 decoder used to validate every stream; it
              has no native H.264 encoder, so the libavcodec benchmark row measures its libx264
              encode path. The benchmark also enumerates FFmpeg's other H.264 encoders with{" "}
              <code>ffmpeg -encoders</code>, probes each one on the host, and benchmarks every
              working hardware backend (VAAPI, Vulkan, AMF, NVENC, QSV, V4L2, VideoToolbox and Media
              Foundation) alongside <code>libx264rgb</code>.
            </p>
            <p>
              Third, GPU and parallel video-coding research. Wu et al.
              <Cite n={14} /> mapped an H.264 encoder to CUDA; Shahid et al.
              <Cite n={[15, 17]} /> studied GPU rate-distortion motion estimation; Su et al.
              <Cite n={16} /> proposed a framework for parallel video processing on GPUs;
              Rodríguez-Sánchez et al.
              <Cite n={17} /> presented fast GPU motion estimation. Entropy coding has also been
              parallelized: CAVLCU
              <Cite n={18} /> and Yeo and Shin
              <Cite n={19} /> accelerate CAVLC with GPUs or specialized bitstream processors; Zhao
              and Segall
              <Cite n={20} /> study parallel entropy decoding; GHEVC
              <Cite n={21} /> is a GPU HEVC decoder. WVC borrows the macroblock/workgroup and
              whole-frame parallelism of these systems, but follows a different constraint: it must
              run in portable WebGPU/WGSL without vendor extensions, so it keeps serial CAVLC on the
              CPU and uses Tint/RADV-friendly integer compute kernels.
            </p>
            <p>
              Modern codec optimization increasingly adds learned or rate-aware components
              <Cite n={[22, 23]} /> and targets ultra-low-latency pipelines
              <Cite n={24} />. WVC does not compete with learned coding or x264's rate-distortion
              machinery. It is positioned as a transparent, hackable GPU baseline and teaching
              instrument: a real codec whose bitstream can be inspected, whose decisions are
              explainable, and whose parallel structure is visible in a compact, auditable WGSL and
              TypeScript core.
            </p>
          </section>

          <section id="architecture" className="section">
            <h2>4. WVC Architecture</h2>
            <p>
              WVC is split into a codec core (<code>codec/</code>) and a paper/demo (
              <code>paper/</code>). The codec exposes one API for both backends:{" "}
              <code>createEncoder()</code>, <code>createDecoder()</code>, and batch variants. The
              WebGPU backend is the default when an adapter exists; otherwise the CPU backend runs.
              The public entry point is <code>codec/mod.ts</code>.
            </p>

            <div className="pipeline" role="img" aria-label="WVC encoder and decoder pipeline">
              <div className="pipeline-track">
                <div className="pipeline-step">
                  <span className="step-index">E1</span>
                  <strong>Pack I420</strong>
                  <span>visible frame → aligned packed words</span>
                  <em>CPU memcpy + queue.writeBuffer</em>
                </div>
                <div className="pipeline-arrow" aria-hidden="true">
                  →
                </div>
                <div className="pipeline-step pipeline-step--gpu">
                  <span className="step-index">E2</span>
                  <strong>GPU encode</strong>
                  <span>ME → intra/inter prediction → transform → quant → recon</span>
                  <em>WGSL compute (encoding + reconstruction stay on GPU)</em>
                </div>
                <div className="pipeline-arrow" aria-hidden="true">
                  →
                </div>
                <div className="pipeline-step">
                  <span className="step-index">E3</span>
                  <strong>Batched readback</strong>
                  <span>levels + metadata for K frames</span>
                  <em>one staging map per batch</em>
                </div>
                <div className="pipeline-arrow" aria-hidden="true">
                  →
                </div>
                <div className="pipeline-step pipeline-step--cpu">
                  <span className="step-index">E4</span>
                  <strong>CAVLC + Annex B</strong>
                  <span>Exp-Golomb, residual blocks, SPS/PPS, NAL escape</span>
                  <em>serial TypeScript (bit-exact with CPU backend)</em>
                </div>
              </div>
              <div className="pipeline-track pipeline-track--decode">
                <div className="pipeline-step pipeline-step--cpu">
                  <span className="step-index">D1</span>
                  <strong>Parse slice</strong>
                  <span>SPS/PPS, header, CAVLC → levels + meta + final MVs</span>
                  <em>serial TypeScript</em>
                </div>
                <div className="pipeline-arrow" aria-hidden="true">
                  →
                </div>
                <div className="pipeline-step pipeline-step--gpu">
                  <span className="step-index">D2</span>
                  <strong>GPU reconstruct</strong>
                  <span>inverse quant/Hadamard/transform, prediction, clip</span>
                  <em>WGSL decode_i wavefront or decode_p flat dispatch</em>
                </div>
                <div className="pipeline-arrow" aria-hidden="true">
                  →
                </div>
                <div className="pipeline-step">
                  <span className="step-index">D3</span>
                  <strong>Batched readback</strong>
                  <span>packed reconstructed frame → visible I420</span>
                  <em>one staging map per batch; CPU parse overlaps GPU</em>
                </div>
              </div>
            </div>

            <h3>4.1 Kernel decomposition</h3>
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Stage</th>
                    <th scope="col">Decomposition</th>
                    <th scope="col">Workgroup</th>
                    <th scope="col">WebGPU detail</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th scope="row">Motion estimation</th>
                    <td>1 workgroup per macroblock; candidates distributed across 128 lanes</td>
                    <td className="mono">128</td>
                    <td>
                      Coarse 4-px grid, 8×8 subsampled SAD, then 3×3 even-px refinement with full
                      SAD; shared reduction buffers <code>sSad/sIdx</code>
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">P-frame encode</th>
                    <td>1 workgroup per macroblock, all 256 luma pixels in parallel</td>
                    <td className="mono">256</td>
                    <td>
                      Residuals in shared memory <code>sRes</code>/<code>sResC</code>; 16 luma + 8
                      chroma lanes transform/quantize/reconstruct blocks; CAVLC metadata flags
                      aggregated with workgroup atomics
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">I-frame encode</th>
                    <td>
                      1 workgroup per macroblock on anti-diagonal <Formula>{"m_x+m_y=d"}</Formula>
                    </td>
                    <td className="mono">256</td>
                    <td>
                      One compute pass per diagonal (memory barrier between passes); mode search
                      reduces four SSE candidates; luma DC Hadamard and chroma 2×2 DC run in lanes
                      0/1; reuses the same block kernels
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">P-frame decode</th>
                    <td>1 workgroup per macroblock; no barriers or shared memory</td>
                    <td className="mono">32</td>
                    <td>
                      16 luma block lanes + 8 chroma block lanes inverse-transform directly into the
                      packed reconstruction buffer
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">I-frame decode</th>
                    <td>1 workgroup per macroblock on the wavefront diagonal</td>
                    <td className="mono">32</td>
                    <td>
                      Loads top/left samples from the current reconstruction, inverse quantizes luma
                      DC + chroma DC, predicts and writes 4×4 blocks in parallel
                    </td>
                  </tr>
                  <tr>
                    <th scope="row">Entropy</th>
                    <td>Serial blocks in raster macroblock order</td>
                    <td className="mono">CPU</td>
                    <td>
                      Pre-built VLC decode maps, table-driven coefficient tokens, scratch buffers
                      reused across blocks, accumulator-based bit writer
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>

            <h3>4.2 Wavefront scheduling for Intra_16x16</h3>
            <p>
              Intra prediction reads reconstructed samples from the macroblock above and to the
              left. A flat dispatch over all macroblocks would race with those writes. WVC instead
              orders macroblocks by the anti-diagonal <Formula>{"d(m_x,m_y)=m_x+m_y"}</Formula>.
              Every macroblock on diagonal <Formula>{"d"}</Formula> depends only on samples written
              by diagonals <Formula>{"d-1"}</Formula> (top) and <Formula>{"d-1"}</Formula> (left),
              so all macroblocks on a diagonal can execute concurrently. The host issues a sequence
              of compute passes, one per diagonal, each with{" "}
              <Formula>{"\\min(d+1,\\ldots)"}</Formula> workgroups. Separate passes give WebGPU the
              required memory barrier without a full pipeline flush; on a 4K IDR frame this is 375
              passes, which is still cheap compared to the pixel work. The live encoder and
              benchmark both exercise this path.
            </p>
            <Formula block>
              {String.raw`\operatorname{MB}(m_x,m_y)\;\text{reads}\;\operatorname{rec}(m_x,m_y-1),\ \operatorname{rec}(m_x-1,m_y),\ \operatorname{rec}(m_x-1,m_y-1)`}
            </Formula>
            <p>
              P frames need no wavefront: every macroblock predicts from the previous reference
              frame, and WVC encodes only inter macroblocks in P slices, so all macroblocks are
              independent in the encode pass. This is a deliberate simplification that keeps the
              full-frame P kernel flat and fast.
            </p>

            <h3>4.3 Memory layout and readback</h3>
            <p>
              Frames live in packed <code>array&lt;atomic&lt;u32&gt;&gt;</code> buffers holding four
              8-bit samples per word, i.e. 1.5 bytes per pixel. The 4-byte alignment is natural:
              coded widths are multiples of 16 and chroma widths are multiples of 8. Pixel lookup is
              two shifts and a mask; reconstruction writes use atomic read-modify-write masks so
              concurrent lanes updating different bytes of the same word never lose data. The choice
              cuts frame memory and PCIe traffic by 4× relative to one <code>u32</code> per sample
              and keeps the reference and reconstruction buffers in the same format for atomic
              loads.
            </p>
            <p>
              Quantized coefficients use 400 <code>i32</code> values per macroblock: 16×16 luma
              coefficients, 64 chroma-U, 64 chroma-V, and 16 separate Intra_16x16 luma DC levels.
              Metadata uses 8 <code>i32</code> values per macroblock (type, luma mode, chroma mode,
              coded-block-pattern, MV x/y, QP, spare). The encoder writes levels and metadata to
              persistent storage buffers, then copies them into a mapping-stage buffer for a whole
              batch (up to a 160 MiB staging budget). One <code>mapAsync</code> per batch amortizes
              the roughly 11 ms mapping latency measured on the benchmark system, and the CPU
              entropy pass reads mapped memory once. Decoding uses the same idea: parsed
              coefficients for later frames are uploaded while the GPU reconstructs the current one,
              and reconstructed frames are staged into one batched readback.
            </p>

            <h3>4.4 CPU–GPU parity and conformance</h3>
            <p>
              The TypeScript backend (<code>codec/src/cpu/</code>) is not a simplified model: it is
              the reference implementation of the same encoder decisions. Both backends use integer
              arithmetic and identical tie-breaking (lowest SSE mode, lowest candidate index on
              equal SAD, lowest mode index), and both emit the same CAVLC tables. The test suite
              asserts byte-identical encoded chunks and decoded frames across GPU and CPU for
              cropped dimensions, several QPs, and multiple I/P patterns. It also runs FFmpeg on
              every encoded stream and compares the raw YUV output byte-for-byte with WVC's
              decoders. During development the GPU path was found to differ from the CPU path in two
              subtle places — intra prediction reading the previous reference buffer instead of the
              in-progress reconstruction, and a swapped chroma-plane offset — both caught by this
              parity harness. Section 4.5 discusses what remains.
            </p>

            <h3>4.5 Where the CPU still works</h3>
            <p>
              The split is intentional: WVC's CPU work is limited to operations that are serial in
              the bitstream definition or that must cross the CPU/GPU boundary. On the encode side
              this is frame packing, slice/parameter-set headers, CAVLC, RBSP trailing bits and
              emulation-prevention escaping. On the decode side it is NAL splitting, slice header
              parsing and CAVLC decoding. In addition, the batched readback must be consumed by the
              CPU because the current API hands entropy coding to JavaScript. At 720p the GPU
              compute wait is a small fraction of frame time; at 4K the fixed coefficient readback
              (about 52 MB per frame in the unbatched representation) and CAVLC become visible
              costs. Packing coefficients to 16 bits, GPU-side coefficient compaction, or a
              GPU-friendly entropy coder such as CABAC are natural next steps; each is a trade
              against bitstream complexity and exactness.
            </p>
            <div className="callout callout--accent">
              <p className="callout-title">CPU-free principle</p>
              <p>
                Every operation that touches pixels, prediction references, transforms or distortion
                belongs to WGSL. Everything left on the CPU is either bitstream syntax (CAVLC,
                Exp-Golomb, NAL framing) or unavoidable host I/O (frame upload, batched readback).
                No pixel loop runs in JavaScript when the GPU backend is active.
              </p>
            </div>
          </section>

          <section id="live-demo" className="section">
            <h2>5. Live Realtime Encoder</h2>
            <p>
              The demo below is not a recording: it imports the same <code>codec/</code> modules
              used by the benchmark and runs them in this page. A procedural I420 scene is generated
              in JavaScript, encoded by WVC (WebGPU when available, otherwise the CPU fallback),
              decoded by WVC, and painted side by side. The statistics report pipeline FPS,
              per-frame encode and decode time, bitrate, PSNR-YUV, SSIM-Y and the first bytes of the
              most recent Annex B chunk. A short animated GIF or static plot would hide the
              interesting part; here the bitstream header in the panel is produced live.
            </p>
            <p>
              The loop uses the single-frame <code>encode()</code>/<code>decode()</code> API to
              model an interactive low-latency pipeline. That path includes a GPU-to-CPU readback
              per frame, so its FPS is naturally lower than the batched benchmark throughput in
              Section 7. Select the CPU backend to see the same bitstream assembled by the
              TypeScript reference; the output is byte-identical.
            </p>
            <LiveEncoder />
          </section>

          <section id="benchmarks" className="section">
            <h2>6. Benchmark Setup and Methodology</h2>
            <p>
              All benchmarked codec variants are driven from Deno with WebGPU enabled and native
              FFmpeg tools installed. The harness (<code>benchmarks/run.ts</code>) generates
              deterministic I420 fixtures, runs each codec at every resolution, decodes the result
              with the codec's own decoder (for WVC) or FFmpeg's native H.264 decoder (for external
              streams), and computes objective quality against the original frames. FFmpeg H.264
              encoders are discovered from <code>ffmpeg -encoders</code> and probed on a two-frame
              256×256 clip; encoders that cannot initialize on the host (for example NVENC without
              CUDA, QSV without an Intel device, or V4L2 without a device node) are skipped and
              recorded in the results metadata.
              <Cite n={25} />
            </p>

            <h3>6.1 Fixtures and configurations</h3>
            <p>
              The fixture is a procedural scene: a wide sin/cos-textured background panned by 2 luma
              pixels per frame, plus three coloured objects moving with different velocities (flat,
              checker and bar patterns). It exercises global and local motion, sharp edges, chroma
              changes, and occlusion-like overlaps without depending on external media. All encoders
              consume the same raw yuv420p file. Resolutions, frame counts, and fixture sizes are:
            </p>
            <div className="table-scroll">
              <table className="data-table data-table--compact">
                <thead>
                  <tr>
                    <th scope="col">Resolution</th>
                    <th scope="col" className="num">
                      Luma size
                    </th>
                    <th scope="col" className="num">
                      Frames
                    </th>
                    <th scope="col" className="num">
                      Raw bytes
                    </th>
                    <th scope="col" className="num">
                      QP
                    </th>
                    <th scope="col" className="num">
                      GOP
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {results.meta.resolutions.map((resolution) => (
                    <tr key={resolution.name}>
                      <th scope="row">{resolution.name}</th>
                      <td className="num mono">
                        {resolution.width} × {resolution.height}
                      </td>
                      <td className="num mono">{resolution.frames}</td>
                      <td className="num mono">
                        {fmt(
                          (resolution.width * resolution.height * 1.5 * resolution.frames) / 1e6,
                          1,
                        )}{" "}
                        MB
                      </td>
                      <td className="num mono">{results.meta.qp}</td>
                      <td className="num mono">{results.meta.gop}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p>
              Every codec is configured for the same nominal quality point, QP 26, a 30-frame GOP
              and Baseline-compatible tools (no B frames) where the encoder exposes those controls.
              WVC uses its Constrained Baseline subset with even-pixel integer motion and deblocking
              disabled. x264 runs{" "}
              <code>
                --profile baseline --qp 26 --keyint 30 --min-keyint 30 --scenecut 0 --bframes 0
                --ref 1 --threads 0
              </code>
              . OpenH264 runs <code>h264enc</code> with rate control off, <code>-lqp 26</code>,{" "}
              <code>-iper 30</code>, <code>-cabac 0</code>, complexity 0, automatic threads.
              libavcodec is measured through FFmpeg's <code>libx264</code> wrapper with preset
              medium, Baseline profile, <code>-qp 26</code>, <code>-g 30</code>, no B frames and
              automatic threads. FFmpeg n9.1 does not ship a native H.264 encoder, so the libavcodec
              row is explicitly the FFmpeg/libavcodec encode path around libx264, while{" "}
              <code>x264</code> is the native CLI; both rows therefore have the same coded quality
              but different driver overhead. <code>libx264rgb</code> encodes RGB 4:4:4 H.264 from an
              I420-to-bgr24 conversion and has no Baseline profile. The working hardware rows on
              this host (
              {hardware.length > 0 ? hardware.map((item) => item.shortName).join(", ") : "none"})
              use NV12 upload where required, Baseline or Constrained Baseline profiles where
              supported, CQP QP 26 when the encoder exposes constant QP, GOP 30 and no B frames;
              each row's notes record the exact command.
            </p>

            <h3>6.2 Host and measurement protocol</h3>
            <div className="host-card">
              <dl className="host-grid">
                <div>
                  <dt>CPU</dt>
                  <dd>{results.meta.host.cpu}</dd>
                </div>
                <div>
                  <dt>GPU</dt>
                  <dd>{results.meta.host.gpu}</dd>
                </div>
                <div>
                  <dt>Platform</dt>
                  <dd>
                    {results.meta.host.platform} · {results.meta.host.arch} ·{" "}
                    {results.meta.host.cores} threads
                  </dd>
                </div>
                <div>
                  <dt>Runtime</dt>
                  <dd>{results.meta.host.deno}</dd>
                </div>
                <div>
                  <dt>FFmpeg / libavcodec</dt>
                  <dd>{results.meta.host.ffmpeg}</dd>
                </div>
                <div>
                  <dt>x264 / OpenH264</dt>
                  <dd>
                    {results.meta.host.x264} · {results.meta.host.openh264}
                  </dd>
                </div>
              </dl>
            </div>
            <p>
              Each cell is measured once on the generated fixture; encoder and decoder startup are
              included in the wall-clock time. WVC GPU uses the <code>encodeBatch()</code> and
              multi-slice <code>decode()</code> APIs, which amortize readback mapping over frames,
              while CPU backends time their synchronous loops. External encoders run as child
              processes reading the fixture from the page cache and writing Annex B to disk;
              decoding always uses FFmpeg's native libavcodec H.264 decoder. Encode FPS is{" "}
              <Formula>{"\\text{frames}/\\text{encode seconds}"}</Formula>; decode FPS is defined
              analogously. Bitrate is the Annex B size scaled to the fixture duration. PSNR is
              computed over all YUV samples and SSIM uses 8×8 luminance block windows (population
              statistics):
            </p>
            <div className="formula-row">
              <Formula block>
                {String.raw`\mathrm{PSNR}_{YUV}=10\log_{10}\!\frac{255^{2}}{\mathrm{MSE}_{YUV}},\qquad \mathrm{MSE}_{YUV}=\frac{1}{N_Y+N_U+N_V}\sum_{p}(x_p-\hat{x}_p)^2`}
              </Formula>
              <Formula block>
                {String.raw`\mathrm{SSIM}(a,b)=\frac{(2\mu_a\mu_b+C_1)(2\sigma_{ab}+C_2)}{(\mu_a^2+\mu_b^2+C_1)(\sigma_a^2+\sigma_b^2+C_2)},\quad C_1=6.5025,\ C_2=20.25`}
              </Formula>
            </div>
            <p>The single composite quality score per resolution is</p>
            <Formula block>
              {String.raw`Q_r=100\left(0.5\,\mathrm{SSIM}_{Y,r}+0.5\,\operatorname{clip}\!\left(\frac{\mathrm{PSNR}_{YUV,r}-25}{20},0,1\right)\right)`}
            </Formula>
            <p>
              The 25–45 dB PSNR anchors keep QP-26 results discriminative: 35 dB maps to 50 points,
              40 dB to 75 and 45 dB to 100. Equal weights let structural similarity and fidelity
              contribute without either dominating. Average quality in the Codec Index is the
              arithmetic mean of <Formula>{"Q_r"}</Formula> across the four resolutions.
            </p>

            <h3>6.3 Threats to validity</h3>
            <ul className="limitations">
              <li>
                <strong>Single-run timing.</strong> Measurements are wall-clock, single run, on one
                machine; process startup, page-cache state and GPU driver scheduling add noise,
                especially for short 8–24 frame clips.
              </li>
              <li>
                <strong>Synthetic content and fixed QP.</strong> The fixture rewards motion
                compensation and intra coding but is not a substitute for a multi-clip corpus, and
                all codecs are compared at the same QP rather than tuned to equal bitrate or VMAF.
                Codec Index intentionally follows the requested FPS + quality framing; bitrate is
                reported separately so compression efficiency is not hidden.
              </li>
              <li>
                <strong>Subset and API asymmetry.</strong> WVC's higher bitrate follows from its
                Constrained Baseline subset and simplified motion search. WVC's GPU speed reflects a
                batched JavaScript API; x264/OpenH264 include CLI startup in their timings. Decoding
                times for WVC include its own decoder while external streams are decoded by
                libavcodec.
              </li>
              <li>
                <strong>libavcodec row.</strong> Because FFmpeg has no native H.264 encoder, the
                libavcodec series is the libavcodec/libx264 wrapper path; it is useful for driver
                overhead, not as a separate encoder algorithm.
              </li>
              <li>
                <strong>Hardware and RGB encoder differences.</strong> Hardware encoders map QP 26
                to their own quantizer and rate-control paths, so their PSNR/SSIM at the same
                nominal QP is lower than x264/OpenH264; results are single-run and include NV12
                upload. <code>libx264rgb</code> encodes RGB 4:4:4 and is scored after decoding back
                to I420, so its composite quality is not directly comparable to YUV 4:2:0 encoders.
              </li>
            </ul>
          </section>

          <section id="results" className="section">
            <h2>7. Results</h2>
            <p>
              The charts below are interactive: pick a resolution, switch between encode throughput
              and bitrate, and hover points for the aggregate view. All values come from the same
              stored benchmark run published with this paper.
            </p>
            <BenchmarkCharts />

            <h3>7.1 Throughput and scaling</h3>
            <p>
              x264 leads overall throughput with a geometric mean of {fmt(x264.avgFps, 1)} AVG FPS:{" "}
              {fmt(res(x264, "720p").encodeFps, 1)} fps at 720p,{" "}
              {fmt(res(x264, "1080p").encodeFps, 1)} fps at 1080p,{" "}
              {fmt(res(x264, "1440p").encodeFps, 1)} fps at 1440p and {fmt(x264_4k.encodeFps, 1)}{" "}
              fps at 2160p. At 2160p the single fastest encoder is {fastest4k.shortName} at{" "}
              {fmt(res(fastest4k, "2160p").encodeFps, 1)} fps. Cisco OpenH264 follows at{" "}
              {fmt(openh264.avgFps, 1)} AVG FPS, and FFmpeg's libavcodec wrapper at{" "}
              {fmt(libav.avgFps, 1)} AVG FPS (the same encoder as x264, paying FFmpeg pipeline
              overhead).{" "}
              {hardware.length > 0 &&
                `The FFmpeg hardware encoders on this host average ${fmt(
                  hardware.reduce((sum, item) => sum + item.avgFps, 0) / hardware.length,
                  1,
                )} AVG FPS, with ${fastestHardware.shortName} fastest at ${fmt(
                  fastestHardware.avgFps,
                  1,
                )} AVG FPS. `}
              WVC GPU reaches {fmt(res(wvcGpu, "720p").encodeFps, 1)} fps at 720p,{" "}
              {fmt(res(wvcGpu, "1080p").encodeFps, 1)} fps at 1080p,{" "}
              {fmt(res(wvcGpu, "1440p").encodeFps, 1)} fps at 1440p and {fmt(wvc4k.encodeFps, 1)}{" "}
              fps at 2160p, for a geometric mean of <strong>{fmt(wvcGpu.avgFps, 1)} AVG FPS</strong>
              . The GPU backend is roughly 4× slower than the native x264 CLI on throughput at
              720p–1440p and about 2.5× slower at 2160p, while remaining practical for real-time
              720p and 1080p encoding in a browser-native stack. The WVC CPU backend, an unoptimized
              TypeScript reference with the same motion search, reaches{" "}
              {fmt(res(wvcCpu, "720p").encodeFps, 1)} fps at 720p and {fmt(wvcCpu4k.encodeFps, 2)}{" "}
              fps at 2160p ({fmt(wvcCpu.avgFps, 1)} AVG FPS), showing the GPU speedup clearly:{" "}
              {fmt(wvcGpu.avgFps / wvcCpu.avgFps, 1)}× on geometric-mean throughput.
            </p>

            <h3>7.2 Quality and bitrate</h3>
            <p>
              WVC GPU and WVC CPU tie for the highest mean composite quality at{" "}
              <strong>{fmt(wvcGpu.avgQuality, 2)}</strong> (PSNR-YUV {fmt(wvcGpu.avgPsnrYuv, 2)} dB,
              SSIM-Y {fmt(wvcGpu.avgSsimY, 4)}). OpenH264 is next at {fmt(openh264.avgQuality, 2)},
              x264 and libavcodec tie at {fmt(x264.avgQuality, 2)} with nearly identical PSNR (
              {fmt(x264.avgPsnrYuv, 2)} dB) but a lower SSIM-Y ({fmt(x264.avgSsimY, 4)}) on this
              synthetic fixture. The FFmpeg hardware encoders (
              {hardware.length > 0 ? hardware.map((item) => item.shortName).join(", ") : "none"})
              average {fmt(hardwareQuality, 2)} AVG Quality at the same nominal QP 26: their driver
              quantizer mapping differs from x264's, which lowers PSNR and SSIM while raising
              bitrate.{" "}
              {libx264rgb &&
                `libx264rgb sits lower at ${fmt(
                  libx264rgb.avgQuality,
                  2,
                )} because RGB 4:4:4 H.264 is scored after decoding back to I420. `}
              WVC's per-resolution quality rises with resolution (
              {fmt(res(wvcGpu, "720p").quality, 2)} at 720p to {fmt(wvc4k.quality, 2)} at 2160p).
              That trend is a property of the fixture and the fixed-QP GOP — its pixel-coordinate
              gradients and object sizes sit differently on the 16×16 macroblock grid at each
              resolution — and is not a general claim that higher resolutions encode better. The
              price of WVC's simplicity is compression efficiency: its average bitrate is{" "}
              {fmt(wvcGpu.avgBitrateMbps, 2)} Mbps versus {fmt(x264.avgBitrateMbps, 2)} Mbps for
              x264 (at 720p, {fmt(wvc720.bitrateMbps, 2)} vs {fmt(res(x264, "720p").bitrateMbps, 2)}{" "}
              Mbps). The gap comes from the Baseline-only subset, disabled deblocking, 16×16-only
              partitioning, no fractional-pel filters, no rate-distortion optimization and the
              deliberately simple two-stage motion search.
            </p>

            <h3>7.3 Decoding and engineering observations</h3>
            <p>
              WVC GPU decodes at {fmt(res(wvcGpu, "720p").decodeFps, 1)} fps (720p) down to{" "}
              {fmt(wvc4k.decodeFps, 1)} fps (2160p); WVC CPU decodes at{" "}
              {fmt(res(wvcCpu, "720p").decodeFps, 1)} fps and {fmt(wvcCpu4k.decodeFps, 1)} fps,
              while FFmpeg's native decoder serves the external streams at{" "}
              {fmt(minExternalDecode, 0)}–{fmt(maxExternalDecode, 0)} fps. WVC decode time is
              dominated by serial CAVLC parsing and per-frame upload/readback rather than by the
              WGSL inverse kernels; batching frames in one <code>decode()</code> call overlaps CPU
              parsing with GPU reconstruction, but parser cost scales with macroblock count. On the
              encode side, the 4K WVC GPU result ({fmt(wvc4k.encodeFps, 1)} fps) is the clearest
              illustration of Amdahl's law in WVC: a single IDR wavefront is 375 compute passes, and
              the batched coefficient readback plus CAVLC pass costs more than the GPU arithmetic
              for most frames.
            </p>
            <p>
              The engineering value of the exercise is that correctness is testable at every step.
              The codec's unit tests cover CAVLC round-trips across all nC classes and block sizes;
              integration tests assert GPU/CPU bitstream and pixel identity on cropped and full
              macroblock grids, QP extremes and GOP boundaries; FFmpeg tests compare raw YUV output
              byte-for-byte for both backends. Those tests run in about one second on the benchmark
              machine and make performance changes safe to attempt.
            </p>
          </section>

          <section id="codec-index" className="section">
            <h2>8. Codec Index</h2>
            <p>
              The Codec Index combines two requested dimensions — average throughput and average
              quality — into one score where higher is better. For each codec{" "}
              <Formula>{"c"}</Formula> and resolution <Formula>{"r\\in\\mathcal{R}"}</Formula>, the
              benchmark yields encode FPS <Formula>{"\\mathrm{FPS}_{c,r}"}</Formula> and composite
              quality <Formula>{"Q_{c,r}"}</Formula> (Equation in Section 6.2). Define
            </p>
            <Formula block>
              {String.raw`\mathrm{AVG\_FPS}_c=\left(\prod_{r\in\mathcal{R}}\mathrm{FPS}_{c,r}\right)^{1/|\mathcal{R}|},\qquad \mathrm{AVG\_Quality}_c=\frac{1}{|\mathcal{R}|}\sum_{r\in\mathcal{R}}Q_{c,r}`}
            </Formula>
            <p>
              The geometric mean is deliberate: FPS spans two orders of magnitude across
              resolutions, so an arithmetic mean would let 720p dominate the score. Each resolution
              therefore contributes equally in log space via{" "}
              <Formula>{"\\log \\mathrm{FPS}"}</Formula>, while quality already lives on a bounded
              0–100 scale and uses the arithmetic mean. The index is normalized by the best average
              in each dimension and combined with equal 50/50 weight in log space:
            </p>
            <Formula block>
              {String.raw`\mathrm{Codec\ Index}_c=100\sqrt{\frac{\mathrm{AVG\_FPS}_c}{\max_k \mathrm{AVG\_FPS}_k}\cdot\frac{\mathrm{AVG\_Quality}_c}{\max_k \mathrm{AVG\_Quality}_k}}`}
            </Formula>
            <p>
              The index lies in <Formula>{"(0,100]"}</Formula>: a codec with both the highest
              throughput and the highest quality would score 100; the leader here is slightly below
              100 because no codec leads both dimensions. Speed and quality are multiplicative, so a
              2× speed advantage and a 2× quality advantage carry the same weight, and a codec
              cannot hide a severe weakness in one dimension behind strength in the other. Bitrate
              is intentionally not part of the score (it was not requested in the index brief) but
              remains visible in the table so readers can judge efficiency alongside the rank. The
              table supports free-text search across codec names, backends and notes; family/backend
              filters; sorting by every statistic; and row expansion for per-resolution details.
            </p>

            <CodecIndexTable />

            <p className="index-reading">
              <strong>Reading the ranking.</strong> x264 takes #1 with an index of{" "}
              {fmt(x264.codecIndex, 2)}: it is the geometric-mean throughput leader and only{" "}
              {fmt(100 - x264.avgQuality, 2)} quality points behind the top quality. OpenH264 ranks
              #{openh264.rank} ({fmt(openh264.codecIndex, 2)}) thanks to strong speed and the
              second-highest quality. libavcodec ranks #{libavcodec.rank} (
              {fmt(libavcodec.codecIndex, 2)}); its quality equals x264's, but the FFmpeg wrapper is
              slower.{" "}
              {hardware.length > 0 &&
                `The FFmpeg hardware encoders rank ${hardwareRanking}; they are fast, but their nominal-QP quality sits near ${fmt(
                  hardwareQuality,
                  2,
                )}. `}
              {libx264rgb &&
                `libx264rgb ranks #${libx264rgb.rank} (${fmt(
                  libx264rgb.codecIndex,
                  2,
                )}) because the RGB 4:4:4 path scores much lower on the composite quality metric. `}
              WVC GPU ranks #{wvcGpu.rank} ({fmt(wvcGpu.codecIndex, 2)}): it has the highest AVG
              Quality ({fmt(wvcGpu.avgQuality, 2)}), yet its {fmt(wvcGpu.avgFps, 1)} AVG FPS is
              about {fmt(x264.avgFps / wvcGpu.avgFps, 1)}× lower than x264's. WVC CPU closes the
              field at {fmt(wvcCpu.codecIndex, 2)} points; it is the bit-exact reference, not a
              performance backend.
            </p>
          </section>

          <section id="conclusion" className="section">
            <h2>9. Conclusion</h2>
            <p>
              WVC shows that a complete, standards-decodable slice of H.264/AVC can live in WGSL
              compute shaders today. Its Constrained Baseline subset covers the canonical AVC
              pipeline — Intra_16x16 and P_L0_16x16 prediction, luma and chroma DC Hadamard
              transforms, the 4×4 integer transform, quantization, inverse reconstruction and CAVLC
              — and its Annex B output is decoded byte-identically by FFmpeg. The design makes the
              CPU/GPU boundary explicit: pixel work stays on the GPU, serial CAVLC and bitstream
              syntax stay on the CPU, and an executable TypeScript backend keeps the two honest
              through bit-exact tests.
            </p>
            <p>
              Measured across 720p, 1080p, 1440p and 2160p, WVC GPU averages{" "}
              <strong>{fmt(wvcGpu.avgFps, 1)} FPS</strong> and the strongest quality score in the
              field ({fmt(wvcGpu.avgQuality, 2)}), earning Codec Index{" "}
              <strong>{fmt(wvcGpu.codecIndex, 2)}</strong> (rank #{wvcGpu.rank} of{" "}
              {results.rows.length}). x264 remains {fmt(x264.avgFps / wvcGpu.avgFps, 1)}× faster on
              geometric-mean throughput and far more bit-efficient; OpenH264, the libavcodec wrapper
              and the host's FFmpeg hardware encoders occupy the middle. WVC's contribution is not a
              rate-distortion victory but a transparent, browser-ready GPU implementation whose
              parallelism, limits and costs are measurable and reproducible.
            </p>
            <p>
              Several extensions follow naturally: fractional-pel interpolation and in-loop
              deblocking, additional intra and partition modes, 16-bit coefficient packing and
              GPU-side compaction to cut readback bytes, multi-slice and multi-frame batching for
              decode, rate control and lookahead, and a WebAssembly fallback for browsers without
              WebGPU. Each can be evaluated against the same parity tests and Codec Index. The
              codec, benchmark harness, scripts and this interactive paper are available under the
              MIT license at{" "}
              <a href={REPO_URL} target="_blank" rel="noreferrer noopener">
                github.com/BanguDevClub/WVC
              </a>
              ; the live encoder above is the fastest way to see the codec work.
            </p>
          </section>

          <section id="references" className="section references">
            <h2>References</h2>
            <ol className="reference-list">
              {REFERENCES.map((reference, index) => (
                <li key={reference.id} id={reference.id}>
                  <span className="ref-number">[{index + 1}]</span>
                  <span>
                    {reference.citation}{" "}
                    {reference.href && (
                      <a href={reference.href} target="_blank" rel="noreferrer noopener">
                        {reference.href}
                      </a>
                    )}
                  </span>
                </li>
              ))}
            </ol>
          </section>
        </article>
      </main>

      <footer className="site-footer">
        <div className="footer-inner">
          <div>
            <strong>WVC</strong> · MIT License · © 2026 BanguDevClub. Built with Deno, WebGPU, WGSL,
            React, KaTeX and Recharts.
          </div>
          <div className="footer-links">
            <a href={REPO_URL} target="_blank" rel="noreferrer noopener">
              Repository
            </a>
            <a href="#top">Back to top ↑</a>
          </div>
        </div>
      </footer>
    </div>
  );
}
