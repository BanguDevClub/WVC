# Security Policy

## Supported versions

| Version | Supported |
| --- | --- |
| 0.1.x (current) | Yes |
| Older / unreleased snapshots | No |

## Reporting a vulnerability

Please report security issues privately through GitHub's private vulnerability reporting:
<https://github.com/BanguDevClub/WVC/security/advisories/new>. Do not open a public issue, pull
request, or discussion for an unpatched vulnerability.

Include as much of the following as you can:

- affected version/commit and component (`codec/`, `paper/`, `benchmarks/`, `scripts/`);
- backend (WebGPU or CPU) and environment (browser/Deno version, OS, GPU/driver);
- a minimal reproducer (input dimensions, QP, stream details, or crafted bitstream/file);
- impact and any suggested fix or mitigation.

We aim to acknowledge reports within a few business days, keep you updated while investigating, and
credit reporters in the advisory unless you prefer otherwise.

## Scope

WVC is a local, offline codec and static web paper. In scope are issues such as:

- out-of-bounds reads/writes, memory exhaustion or panics triggered by crafted SPS/PPS/slice data
  in the decoder parser or WebGPU buffer setup;
- WebGPU validation errors or shader hangs/loops caused by untrusted input parameters
  (dimensions, QP, GOP size, stream syntax);
- cross-site scripting or unsafe HTML injection in the paper or live encoder (for example via
  stream/file content rendered into the page);
- dependency vulnerabilities that materially affect WVC's shipped code or tooling.

Out of scope: issues requiring a compromised local machine or browser, denial of service from
deliberately enormous legitimate workloads (e.g. 8K frames), differences from a full H.264 decoder
(WVC intentionally supports only its documented Constrained Baseline subset), and purely
rate-distortion/quality concerns.

## Design notes relevant to security

- WVC's decoder is a constrained parser for the documented subset. `BitReader` bounds-check
  reads; `splitAnnexB` validates `forbidden_zero_bit`; unsupported profiles/tools are rejected with
  errors. Dimension and QP values should still be treated as untrusted: browser/Deno WebGPU limits
  and memory budgets apply when allocating levels/frame buffers.
- Codec code runs in the JavaScript/WebGPU sandbox. It performs no network, filesystem, or process
  I/O; CLI scripts (`benchmarks/`, `scripts/`) invoke local tools by design when run by a developer.
- The paper renders trusted KaTeX output through `dangerouslySetInnerHTML` and React-escaped text for
  all user-facing strings. Do not pass untrusted input into raw HTML.
- Benchmark subprocesses use fixed argument arrays (`Deno.Command` without a shell); fixture names
  and paths are generated locally.

## Dependency updates

Dependencies are pinned in `package.json` and locked via Deno. Run `deno task reinstall && deno task
validate` after updating. Report dependency advisories affecting WVC through the same private
channel.
