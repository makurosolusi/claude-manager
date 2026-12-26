import { parseArgs } from "node:util";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { shotsDir } from "../browser/browser.paths.ts";
import type { BrowserDeps } from "../browser/browser.deps.ts";
import { execVerb } from "../browser/browser.session.ts";
import { projectKeyOf } from "../host/pins.ts";
import { PAGE_PROBE, writeShotNote } from "../proofs/proofs.shot.note.ts";
import { defaultSession, printFail, sessionIdArg, type BrowserIo } from "./browser.command.io.ts";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const PNG_WIDTH_AT = 16;
const PNG_HEIGHT_AT = 20;
const KB = 1024;

/** `width x height` from a PNG header; null for anything else. */
const pngSize = (bytes: Uint8Array): string | null => {
  const b = Buffer.from(bytes);
  return b.length >= PNG_HEIGHT_AT + 4 && b.subarray(0, 4).equals(PNG_SIGNATURE) ? `${b.readUInt32BE(PNG_WIDTH_AT)}x${b.readUInt32BE(PNG_HEIGHT_AT)}` : null;
};

/** The newest earlier shot of this session (names sort by time), or null. */
function previousShot(id: string, current: string): string | null {
  const mine = readdirSync(shotsDir()).filter((f) => f.startsWith(`${id}-`) && f.endsWith(".png")).map((f) => join(shotsDir(), f)).filter((p) => p < current).sort();
  return mine.at(-1) ?? null;
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && Buffer.from(a).equals(Buffer.from(b));

/** What a step of agent-browser's `batch --json` answers. */
interface BatchStep { success?: boolean; error?: string | null; result?: { result?: unknown } | null }

/**
 * Runs the screenshot and the page probe in one agent-browser process. `execVerb` still sees a plain screenshot (its audit,
 * guards and loop count); the probe's answer goes to `probed`, undefined when the page gave none.
 */
function withProbe(deps: BrowserDeps, probed: (answer: unknown) => void): BrowserDeps {
  const run: BrowserDeps["run"] = async (argv, stdin) => {
    const at = argv.indexOf("screenshot");
    if (at < 0) return deps.run(argv, stdin);
    const r = await deps.run([...argv.slice(0, at), "--json", "batch"], JSON.stringify([argv.slice(at), ["eval", PAGE_PROBE]]));
    let steps: BatchStep[];
    try {
      steps = JSON.parse(r.out) as BatchStep[];
    } catch {
      return { ...r, code: r.code || 1 }; // no JSON: agent-browser failed before the steps ran, its own message stands
    }
    const [shot, probe] = steps;
    probed(probe?.result?.result);
    return shot?.success ? { code: 0, out: argv[at + 1] ?? "", err: r.err } : { code: r.code || 1, out: "", err: shot?.error ?? r.err };
  };
  return { ...deps, run };
}

/** `browser shot`: saves a screenshot, then says where, how big, and whether it differs from the last one of the session. */
export async function runShot(args: string[], io: BrowserIo, usage: (problem: string) => Error): Promise<number> {
  const r0 = parseArgs({ args, options: { session: { type: "string" } }, allowPositionals: true });
  if (r0.positionals.length) throw usage(`shot: unexpected "${r0.positionals[0]}"`);
  const id = sessionIdArg((r0.values.session as string | undefined) ?? defaultSession(io.caller), io.caller, "shot");
  mkdirSync(shotsDir(), { recursive: true }); // a fresh home has no shots folder yet
  const path = join(shotsDir(), `${id}-${new Date(io.deps.now()).toISOString().replace(/[:.]/g, "-")}.png`);
  let probed: unknown;
  const r = await execVerb(id, ["screenshot", path], io.caller, withProbe(io.deps, (answer) => void (probed = answer)));
  if (r.code !== 0) return printFail(r, io);
  const bytes = new Uint8Array(await Bun.file(path).arrayBuffer());
  const size = pngSize(bytes);
  io.out(`${path}\n${size ? `${size} px, ` : ""}${Math.max(1, Math.round(bytes.length / KB))} KB. Open it with your Read tool to see it.`);
  if (size) {
    try {
      writeShotNote(path, probed, size, io.deps.now(), projectKeyOf(process.cwd()));
    } catch (err) {
      io.err(`shot: the page of ${path} was not noted, the shot itself is fine: ${(err as Error).message}`);
    }
  }
  const before = previousShot(id, path);
  if (before && sameBytes(bytes, new Uint8Array(await Bun.file(before).arrayBuffer()))) io.out(`identical to the previous shot (${before}): nothing visible changed. Next: claude-manager browser snapshot -i to read the page as text.`);
  return 0;
}
