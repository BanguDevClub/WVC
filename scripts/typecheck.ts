#!/usr/bin/env -S deno run -A
/** Type-check codec, tests, scripts, benchmarks and the React paper with Deno. */

import { rootPath, run, tsFilesIn } from "./_shared.ts";

const files = [
  rootPath("codec", "mod.ts"),
  ...(await tsFilesIn("codec/tests")),
  ...(await tsFilesIn("scripts")),
  ...(await tsFilesIn("benchmarks")),
  rootPath("paper", "src", "main.tsx"),
];
await run("deno", ["check", ...files]);
console.log(`\nType-check passed for ${files.length} modules.`);
