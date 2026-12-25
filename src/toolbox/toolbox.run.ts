import { lstat, realpath, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { extname, isAbsolute, resolve, sep } from "node:path";
import { selfCheck } from "./confine.check";
import { makeMark } from "./confine.survivors";
import { parseHost } from "./toolbox.names";
import { startProxy } from "./toolbox.proxy";
import { runConfined, toolboxDeps, toolEnv } from "./toolbox.spawn";
import type { ConfineSpec, ToolboxDeps, ToolRunInput, ToolRunResult } from "./toolbox.types";

/** True when `path` is `dir` or lies inside it. */
const within = (path: string, dir: string) => path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

async function canonical(name: string, path: string, kind: "folder" | "file"): Promise<string> {
  if (!isAbsolute(path)) throw new Error(`${name} must be an absolute path: ${path}`);
  let real: string;
  let info;
  try {
    // A folder that is itself a link could have been put there to widen the next run.
    if (kind === "folder" && (await lstat(resolve(path))).isSymbolicLink()) throw Object.assign(new Error("a link"), { code: "it is a link" });
    real = await realpath(path);
    info = await stat(real);
  } catch (err) {
    throw new Error(`${name} cannot be used: ${path} (${(err as NodeJS.ErrnoException).code ?? "error"})`, { cause: err });
  }
  if (kind === "folder" ? !info.isDirectory() : !info.isFile()) throw new Error(`${name} is not a ${kind}: ${path}`);
  return real;
}

/** The canonical folders and the command of a run; throws with the reason when the input is not acceptable. */
async function prepare(input: ToolRunInput, runtime: string): Promise<{ spec: ConfineSpec; command: string[] }> {
  if (!Number.isFinite(input.timeoutMs) || input.timeoutMs <= 0) throw new Error(`timeoutMs must be above 0: ${input.timeoutMs}`);
  if (!Number.isInteger(input.maxOutput) || input.maxOutput < 0) throw new Error(`maxOutput must be a whole number of bytes: ${input.maxOutput}`);
  if (input.grant.project !== "none" && !input.projectDir) throw new Error(`projectDir is needed for project "${input.grant.project}"`);
  if (input.grant.network) {
    const hosts = input.grant.hosts ?? [];
    if (!hosts.length) throw new Error("network needs at least one host");
    const bad = hosts.find((h) => !parseHost(h));
    if (bad !== undefined) throw new Error(`not a host name: ${bad}`);
  }

  const folders: [string, string][] = [
    ["toolDir", await canonical("toolDir", input.toolDir, "folder")],
    ["workDir", await canonical("workDir", input.workDir, "folder")],
  ];
  if (input.grant.project !== "none") folders.push(["projectDir", await canonical("projectDir", input.projectDir!, "folder")]);
  const home = await realpath(homedir());
  // The run's mark lives in the temp folder: a tool that could read all of it would look like any other process.
  const temp = await realpath(tmpdir());
  for (const [i, [name, dir]] of folders.entries()) {
    if (within(home, dir)) throw new Error(`${name} must not be the home folder or one above it: ${dir}`);
    if (within(temp, dir)) throw new Error(`${name} must not be the temp folder or one above it: ${dir}`);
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
  const command = [...(ext === ".sh" ? ["/bin/sh"] : [program, "--no-install", "--no-env-file"]), entry, ...input.args];
  return { spec: { runtime: program, toolDir, workDir, projectDir, grant: input.grant }, command };
}

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** `ran`: refused only after the script was started, so it may have done its work. */
export type RunToolResult = Extract<ToolRunResult, { kind: "ran" }> | (Extract<ToolRunResult, { kind: "refused" }> & { ran?: true });

/** `onMark` hears the run's mark before anything is started (macOS); when it throws, nothing is. */
export type RunToolInput = ToolRunInput & { onMark?: (path: string) => void };

/** Runs one tool script confined to its grant. It never runs a script unconfined. */
export async function runTool(input: RunToolInput, deps: ToolboxDeps = toolboxDeps): Promise<RunToolResult> {
  let prepared;
  try {
    prepared = await prepare(input, deps.runtime);
  } catch (err) {
    return { kind: "refused", reason: "bad-input", detail: message(err) };
  }
  const check = await selfCheck(deps);
  if (!check.ok) return { kind: "refused", reason: check.reason, detail: check.why };
  const { spec, command } = prepared;
  let spawned = false;
  const spawn: ToolboxDeps["spawn"] = (argv, options) => {
    const child = deps.spawn(argv, options);
    spawned = true;
    return child;
  };
  let proxy: Awaited<ReturnType<typeof startProxy>> | undefined;
  let mark: Awaited<ReturnType<typeof makeMark>> | undefined;
  try {
    try {
      proxy = spec.grant.network ? await startProxy(spec.grant.hosts!, deps.net) : undefined;
      mark = deps.platform === "darwin" ? await makeMark() : undefined;
      if (input.signal?.aborted) return { kind: "refused", reason: "cancelled", detail: "the run was cancelled before it started" };
      if (mark) input.onMark?.(mark.path);
      const { started, ...result } = await runConfined({ ...deps, spawn }, { ...spec, proxyPort: proxy?.port, mark: mark?.path }, command, {
        cwd: spec.workDir,
        env: toolEnv(spec.workDir, proxy?.url),
        stdin: input.stdin,
        timeoutMs: input.timeoutMs,
        maxOutput: input.maxOutput,
        mark: mark?.path,
        signal: input.signal,
      });
      if (!started) {
        return { kind: "refused", reason: "cannot-confine", detail: `the sandbox never started the script (exit ${result.exitCode}): ${result.stderr.trim().slice(0, 300)}` };
      }
      return { kind: "ran", ...result };
    } finally {
      proxy?.close();
      await mark?.remove();
    }
  } catch (err) {
    return { kind: "refused", reason: "cannot-confine", detail: `could not ${spawned ? "finish" : "run"} ${input.entry}: ${message(err)}`, ...(spawned ? { ran: true } : {}) };
  }
}
