#!/usr/bin/env -S deno run -A
/** Run the WVC benchmark harness and publish results to the paper. */

import { run } from "./_shared.ts";

await run("deno", ["run", "-A", "--unstable-webgpu", "benchmarks/run.ts", ...Deno.args]);
