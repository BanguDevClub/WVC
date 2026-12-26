#!/usr/bin/env -S deno run -A
/** Run the WVC codec test suite with WebGPU enabled. */

import { rootPath, run } from "./_shared.ts";

await run("deno", ["test", "-A", "--unstable-webgpu", ...Deno.args, rootPath("codec", "tests")]);
