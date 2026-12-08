// SPIKE: do not merge
// Light helpers (no build deps): the stub, the atomic pointer switch and the layout.
import { cpSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { devNull } from "node:os";
import { join } from "node:path";
import pkg from "../../package.json" with { type: "json" };

export const PINNED = pkg.packageManager.replace(/^bun@/, "");
/** The §1 flags every split spawn passes. */
export const SPLIT_FLAGS = [`--config=${devNull}`, "--no-env-file", "--no-install"];

/** Stub: pinned-version check first (G3b), then the app's exported `run` (import.meta.main is false when imported). */
export function stubSource(ver: string, pin: string = PINNED): string {
  return `// SPIKE: do not merge
if (Bun.version !== ${JSON.stringify(pin)}) {
  console.error("claude-manager: this runtime is Bun " + Bun.version + ", the app needs Bun ${pin}; run: claude-manager update");
  process.exit(1);
}
// Workaround: the dashboard's HTML manifest names its chunks "./chunk-x.js" and Bun.serve resolves them against process.cwd().
if (Bun.argv[2] === "dashboard") process.chdir(import.meta.dir + "/${ver}");
const { run } = await import("./${ver}/cli.js");
process.exitCode = await run(Bun.argv.slice(2));
`;
}

/** Atomic pointer switch: write a temp file, rename over current.js. */
export function pointCurrent(appDir: string, ver: string, pin?: string): void {
  const tmp = join(appDir, `current.js.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
  writeFileSync(tmp, stubSource(ver, pin));
  renameSync(tmp, join(appDir, "current.js"));
}

/** Lays out <appDir>/<ver>/ (copy of the build) and current.js. */
export function installApp(appDir: string, ver: string, build: string, pin?: string): void {
  mkdirSync(appDir, { recursive: true });
  cpSync(build, join(appDir, ver), { recursive: true });
  pointCurrent(appDir, ver, pin);
}
