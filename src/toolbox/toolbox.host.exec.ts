import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { maskText } from "../claude/secret.mask.ts";
import { hashFiles } from "./store.read.ts";
import { Refused, type Start } from "./toolbox.host.checks.ts";
import { OUTPUT_HIDDEN, type ToolCaseReply, type ToolRefusal, type ToolRunReply } from "./toolbox.host.types.ts";
import type { runTool } from "./toolbox.run.ts";
import { HIDDEN_WORK } from "./toolbox.runs.ts";
import type { ToolRunInput, ToolRunResult } from "./toolbox.types.ts";

// Runs a checked tool from a private copy. All output is masked here, before it leaves the host or is written anywhere.

export const MAX_OUTPUT = 24 * 1024;
/** Read past the limit, so a secret at the cut is still seen whole by the mask. */
const MASK_MARGIN = 4 * 1024;
/** Failing cases whose output is sent back; the socket line is bounded. */
const SHOWN_FAILURES = 3;

export interface Exec {
  run: typeof runTool;
  signal: AbortSignal;
  /** The whole time a test may take. */
  testMs: number;
  /** Keeps the run's mark on disk, for the next host should this one crash. */
  onMark: (path: string) => void;
  /** What happened so far, also when the run ends in a refusal. */
  seen: { ran: boolean; survivors: number[] };
}

/** A refusal after the tool had started. */
export class Stopped extends Refused {
  constructor(message: string, readonly mayChange: boolean, readonly left: Pick<ToolRefusal, "survivors">) {
    super(message);
  }
}

/** Writes the loaded files to `runDir/tool` and proves the copy has the checked hash; returns the folder. */
export function copyTool(runDir: string, start: Start): string {
  const dir = join(runDir, "tool");
  const { files, sha256 } = start.loaded;
  mkdirSync(dir, { mode: 0o700 });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true, mode: 0o700 });
    writeFileSync(join(dir, path), text, { flag: "wx", mode: 0o600 });
  }
  const copied = Object.fromEntries(Object.keys(files).map((path) => [path, readFileSync(join(dir, path))]));
  if (hashFiles(copied) !== sha256) throw new Refused(`the private copy of tool ${start.id} differs from the checked one.`);
  return dir;
}

/**
 * Masked and cut to the limit. A stream the runner itself cut may end in half a secret the mask cannot know; earlier
 * masking shrinks the text and moves that half inside the limit, so the last margin goes too.
 */
function masked(text: string): { text: string; cut: boolean } {
  const bytes = Buffer.from(maskText(text).text);
  const rawCut = Buffer.byteLength(text) >= MAX_OUTPUT + MASK_MARGIN;
  const end = rawCut ? Math.min(MAX_OUTPUT, Math.max(0, bytes.length - MASK_MARGIN)) : MAX_OUTPUT;
  return { text: bytes.subarray(0, end).toString("utf8"), cut: rawCut || bytes.length > end };
}

type Ran = Extract<ToolRunResult, { kind: "ran" }>;

function folder(path: string): string {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  return path;
}

/** One confined run of the copy; a runner refusal or a cancelled run becomes `Refused`. */
async function once(exec: Exec, toolDir: string, start: Start, o: Pick<ToolRunInput, "args" | "stdin" | "timeoutMs" | "workDir" | "projectDir">): Promise<Ran> {
  const { project, network, hosts } = start.reach;
  const result = await exec.run({
    ...o,
    entry: join(toolDir, start.loaded.entry),
    toolDir,
    grant: { project, network, hosts },
    maxOutput: MAX_OUTPUT + MASK_MARGIN,
    signal: exec.signal,
    onMark: exec.onMark,
  });
  if (result.kind === "ran" || result.ran) exec.seen.ran = true;
  if (result.kind === "refused") throw new Refused(`${result.ran ? "the run did not end cleanly" : "this computer could not run it confined"}: ${masked(result.detail).text}`);
  exec.seen.survivors.push(...result.survivors);
  return result;
}

export async function execRun(exec: Exec, runId: string, runDir: string, start: Start): Promise<ToolRunReply> {
  const toolDir = copyTool(runDir, start);
  const workDir = folder(join(runDir, "work"));
  const ran = await once(exec, toolDir, start, {
    args: start.args,
    workDir,
    projectDir: start.reach.project === "none" ? undefined : start.projectRoot,
    timeoutMs: start.loaded.manifest.timeoutS * 1000,
  });
  const out = masked(ran.stdout);
  const err = masked(ran.stderr);
  return {
    runId, id: start.id, version: start.version, exitCode: ran.exitCode, stdout: out.text, stderr: err.text,
    truncated: ran.truncated || out.cut || err.cut, timedOut: ran.timedOut, ms: Math.round(ran.ms), workDir,
  };
}

/**
 * Every case in its own empty work folder and empty scratch project, never the real one. A hidden test gives nothing the
 * tool can put words in: no output, no exit code, no reason of a refusal, and its work folders do not stay.
 */
export async function execTest(exec: Exec, runDir: string, start: Start): Promise<ToolCaseReply[]> {
  const toolDir = copyTool(runDir, start);
  const deadline = Date.now() + exec.testMs;
  const out: ToolCaseReply[] = [];
  let shown = 0;
  for (const [i, c] of start.loaded.cases.entries()) {
    const left = deadline - Date.now();
    if (left <= 0 || exec.signal.aborted) throw new Refused(exec.signal.aborted ? "the test was cancelled." : "the test took too long, so it has no result.");
    const going = once(exec, toolDir, start, {
      args: c.args,
      stdin: c.stdin,
      workDir: folder(join(runDir, start.hidden ? HIDDEN_WORK : "work", String(i + 1))),
      projectDir: start.reach.project === "none" ? undefined : folder(join(runDir, "project", String(i + 1))),
      timeoutMs: Math.min(left, start.loaded.manifest.timeoutS * 1000),
    });
    const ran = await (!start.hidden ? going : going.catch(() => {
      // The reason is dropped on purpose, also as a cause: it can quote the tool.
      throw new Refused(exec.signal.aborted ? "the test was cancelled." : `case ${i + 1} was refused by the limits. ${OUTPUT_HIDDEN}`);
    }));
    // Judged on the raw text, which never leaves this function unmasked.
    const exitExpected = ran.exitCode === c.exit;
    const ok = !ran.timedOut && exitExpected && c.stdout.every((s) => ran.stdout.includes(s));
    if (start.hidden) {
      out.push({ n: i + 1, ok, timedOut: ran.timedOut, exitExpected });
      continue;
    }
    const show = !ok && shown++ < SHOWN_FAILURES;
    out.push({ n: i + 1, ok, exitCode: ran.exitCode, timedOut: ran.timedOut, ...(show ? { stdout: masked(ran.stdout).text, stderr: masked(ran.stderr).text } : {}) });
  }
  if (exec.signal.aborted) throw new Refused("the test was cancelled.");
  return out;
}
