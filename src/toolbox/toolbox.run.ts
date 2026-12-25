import { realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, isAbsolute, sep } from "node:path";
import { selfCheck } from "./confine.check";
import { confinedArgv, runCaptured, toolboxDeps, toolEnv } from "./toolbox.spawn";
import type { ConfineSpec, ToolboxDeps, ToolRunInput, ToolRunResult } from "./toolbox.types";

/** True when `path` is `dir` or lies inside it. */
const within = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

async function canonical(name: string, path: string, kind: "folder" | "file"): Promise<string> {
  if (!isAbsolute(path)) throw new Error(`${name} must be an absolute path: ${path}`);
  let real: string;
  let info;
  try {
    real = await realpath(path);
    info = await stat(real);
  } catch (err) {
    throw new Error(`${name} cannot be opened: ${path} (${(err as NodeJS.ErrnoException).code ?? "error"})`, { cause: err });
  }
  if (kind === "folder" ? !info.isDirectory() : !info.isFile()) throw new Error(`${name} is not a ${kind}: ${path}`);
  return real;
}

/** The canonical folders and the command of a run; throws with the reason when the input is not acceptable. */
async function prepare(input: ToolRunInput, runtime: string): Promise<{ spec: ConfineSpec; command: string[] }> {
  if (!Number.isFinite(input.timeoutMs) || input.timeoutMs <= 0) throw new Error(`timeoutMs must be above 0: ${input.timeoutMs}`);
  if (!Number.isInteger(input.maxOutput) || input.maxOutput < 0) throw new Error(`maxOutput must be a whole number of bytes: ${input.maxOutput}`);
  if (input.grant.project !== "none" && !input.projectDir) throw new Error(`projectDir is needed for project "${input.grant.project}"`);

  const folders: [string, string][] = [
    ["toolDir", await canonical("toolDir", input.toolDir, "folder")],
    ["workDir", await canonical("workDir", input.workDir, "folder")],
  ];
  if (input.grant.project !== "none") folders.push(["projectDir", await canonical("projectDir", input.projectDir!, "folder")]);
  const home = await realpath(homedir());
  for (const [i, [name, dir]] of folders.entries()) {
    if (within(home, dir)) throw new Error(`${name} must not be the home folder or one above it: ${dir}`);
    // Overlap would let what is writable in one change what is read only in another.
    for (const [other, otherDir] of folders.slice(i + 1)) {
      if (within(dir, otherDir) || within(otherDir, dir)) throw new Error(`${name} and ${other} must not contain each other: ${dir}, ${otherDir}`);
    }
  }
  const [toolDir, workDir, projectDir] = folders.map(([, dir]) => dir) as [string, string, string | undefined];

  const entry = await canonical("entry", input.entry, "file");
  if (!within(entry, toolDir)) throw new Error(`entry is not inside toolDir: ${input.entry}`);
  const ext = extname(entry);
  if (ext !== ".ts" && ext !== ".js" && ext !== ".sh") throw new Error(`entry must be a .ts, .js or .sh file: ${input.entry}`);
  const program = await realpath(runtime);
  const command = [...(ext === ".sh" ? ["/bin/sh"] : [program, "--no-install"]), entry, ...input.args];
  return { spec: { runtime: program, toolDir, workDir, projectDir, grant: input.grant }, command };
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Runs one tool script confined to its grant. It never runs a script unconfined. */
export async function runTool(input: ToolRunInput, deps: ToolboxDeps = toolboxDeps): Promise<ToolRunResult> {
  let prepared;
  try {
    prepared = await prepare(input, deps.runtime);
  } catch (err) {
    return { kind: "refused", reason: "bad-input", detail: message(err) };
  }
  const check = await selfCheck(deps);
  if (!check.ok) return { kind: "refused", reason: check.reason, detail: check.why };
  const { spec, command } = prepared;
  try {
    const argv = await confinedArgv(deps, spec, command);
    const result = await runCaptured(deps, argv, {
      cwd: spec.workDir,
      env: toolEnv(spec.workDir),
      stdin: input.stdin,
      timeoutMs: input.timeoutMs,
      maxOutput: input.maxOutput,
    });
    return { kind: "ran", ...result };
  } catch (err) {
    return { kind: "refused", reason: "cannot-confine", detail: `could not start ${input.entry}: ${message(err)}` };
  }
}
