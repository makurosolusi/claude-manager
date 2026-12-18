// Release step: rebuild the feedback-server binaries locally so the owner never deploys a stale build.
// Builds only; nothing is uploaded or deployed and no server is contacted.
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";

const FEEDBACK_DIR = resolve(import.meta.dir, "..", "feedback-server");
const BUILD_TIMEOUT_MS = 10 * 60_000;

/** The package script that builds each binary, and the file (under feedback-server/) it writes. */
export const FEEDBACK_BINARIES = [
  { script: "build:android", out: "dist/app" },
  { script: "build:linux-arm64", out: "dist/app-linux-arm64" },
] as const;

/** `sha256  size  path` for one built file. */
export async function describeBinary(path: string): Promise<string> {
  const bytes = new Uint8Array(await Bun.file(path).arrayBuffer());
  const sha = createHash("sha256").update(bytes).digest("hex");
  return `${sha}  ${bytes.byteLength} bytes  ${path}`;
}

/** Builds both binaries (removing any old file first, so a stale one can never be reported) and returns one line per file. */
export async function buildFeedbackBinaries(dir: string = FEEDBACK_DIR): Promise<string[]> {
  const lines: string[] = [];
  for (const { script, out } of FEEDBACK_BINARIES) {
    const path = join(dir, out);
    await Bun.file(path).delete().catch(() => undefined); // absent on a first build; the check below proves the new one exists
    const p = Bun.spawn(["bun", "run", script], { cwd: dir, stdout: "inherit", stderr: "inherit", stdin: "ignore", timeout: BUILD_TIMEOUT_MS, killSignal: "SIGKILL" });
    const code = await p.exited;
    if (code !== 0) throw new Error(`feedback-server \`bun run ${script}\` failed (${p.signalCode ?? `exit ${code}`})`);
    if (!(await Bun.file(path).exists())) throw new Error(`feedback-server \`bun run ${script}\` did not produce ${path}`);
    lines.push(await describeBinary(path));
  }
  return lines;
}

if (import.meta.main) for (const l of await buildFeedbackBinaries()) console.log(l);
