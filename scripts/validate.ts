#!/usr/bin/env -S deno run -A
/** Full local quality gate: format check, lint, typecheck, tests, paper build. */

import { run } from "./_shared.ts";

const steps: { label: string; command: string; args: string[] }[] = [
  { label: "format check", command: "deno", args: ["run", "-A", "scripts/format.ts", "--check"] },
  { label: "lint", command: "deno", args: ["run", "-A", "scripts/lint.ts"] },
  { label: "typecheck", command: "deno", args: ["run", "-A", "scripts/typecheck.ts"] },
  { label: "tests", command: "deno", args: ["run", "-A", "--unstable-webgpu", "scripts/test.ts"] },
  { label: "paper build", command: "deno", args: ["run", "-A", "scripts/build.ts"] },
];

for (const step of steps) {
  console.log(`\n=== validate: ${step.label} ===`);
  await run(step.command, step.args);
}
console.log("\nAll validation steps passed.");
