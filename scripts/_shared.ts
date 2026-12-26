/** Shared helpers for the WVC QoL scripts. */

import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = fileURLToPath(new URL("..", import.meta.url));

export function rootPath(...parts: string[]): string {
  return join(ROOT, ...parts);
}

export async function run(
  command: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string> } = {},
): Promise<void> {
  console.log(`\n$ ${command} ${args.join(" ")}`);
  const child = new Deno.Command(command, {
    args,
    cwd: options.cwd ?? ROOT,
    env: options.env,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  }).spawn();
  const status = await child.status;
  if (!status.success) {
    throw new Error(`Command failed (${status.code}): ${command} ${args.join(" ")}`);
  }
}

export async function exists(path: string): Promise<boolean> {
  try {
    await Deno.stat(path);
    return true;
  } catch {
    return false;
  }
}

export async function removePath(path: string): Promise<void> {
  try {
    await Deno.remove(path, { recursive: true });
    console.log(`removed ${path.replace(`${ROOT}/`, "")}`);
  } catch (error) {
    if (!(error instanceof Deno.errors.NotFound)) throw error;
  }
}

export async function tsFilesIn(directory: string): Promise<string[]> {
  const files: string[] = [];
  for await (const entry of Deno.readDir(rootPath(directory))) {
    if (entry.isFile && /\.(ts|tsx)$/.test(entry.name)) {
      files.push(rootPath(directory, entry.name));
    }
  }
  return files.sort();
}

export function biomeBin(): string {
  return rootPath("node_modules", ".bin", "biome");
}
