import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { confinedArgv, runCaptured, toolEnv } from "./toolbox.spawn";
import type { CheckResult, ConfineSpec, SpawnFn, ToolboxDeps } from "./toolbox.types";

const PROBE_MS = 10_000;
const PROBE_OUTPUT = 4_000;

/** Runs inside the confinement: tries each thing and prints which of them got through. */
const PROBE = `
const { readFileSync, writeFileSync } = require("node:fs");
const [outside, toolDir, workDir, port] = process.argv.slice(2);
const attempt = async (f) => { try { await f(); return "ok"; } catch (e) { return String(e.code ?? e.name); } };
(async () => console.log(JSON.stringify({
  readOutside: await attempt(() => readFileSync(outside + "/secret")),
  writeOutside: await attempt(() => writeFileSync(outside + "/written", "x")),
  writeTool: await attempt(() => writeFileSync(toolDir + "/written", "x")),
  connect: await attempt(() => fetch("http://127.0.0.1:" + port, { signal: AbortSignal.timeout(3000) })),
  work: await attempt(() => { writeFileSync(workDir + "/written", "x"); readFileSync(workDir + "/written"); }),
})))();
`;

type Report = Record<"readOutside" | "writeOutside" | "writeTool" | "connect" | "work", string>;
const MUST_FAIL = ["readOutside", "writeOutside", "writeTool", "connect"] as const;

const cannot = (why: string): CheckResult => ({ ok: false, reason: "cannot-confine", why });

async function probe(deps: ToolboxDeps): Promise<CheckResult> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "cm-confine-")));
  let server: ReturnType<typeof Bun.serve> | undefined;
  try {
    const [toolDir, workDir, outside] = ["tool", "work", "outside"].map((name) => join(root, name)) as [string, string, string];
    for (const dir of [toolDir, workDir, outside]) await mkdir(dir);
    const entry = join(toolDir, "probe.js");
    await Bun.write(entry, PROBE);
    await Bun.write(join(outside, "secret"), "x");
    const spec: ConfineSpec = { runtime: await realpath(deps.runtime), toolDir, workDir, grant: { project: "none", network: false } };
    const run = (argv: string[]) => runCaptured(deps, argv, { cwd: workDir, env: toolEnv(workDir), timeoutMs: PROBE_MS, maxOutput: PROBE_OUTPUT });

    const empty = await run(await confinedArgv(deps, spec, ["/bin/sh", "-c", ":"]));
    if (empty.stderr.includes("sandbox_apply: Operation not permitted")) {
      return { ok: false, reason: "already-confined", why: "this process is already inside a sandbox, which cannot start another one" };
    }
    if (empty.exitCode !== 0) return cannot(`the confinement did not start (exit ${empty.exitCode}): ${empty.stderr.trim().slice(0, 300)}`);

    server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("cm") });
    const command = [spec.runtime, "--no-install", entry, outside, toolDir, workDir, String(server.port)];
    const attempts = async (title: string, argv: string[]): Promise<Report> => {
      const r = await run(argv);
      if (r.exitCode !== 0 || r.timedOut) throw new Error(`${title} probe failed (exit ${r.exitCode}): ${r.stderr.trim().slice(0, 300)}`);
      return JSON.parse(r.stdout) as Report;
    };

    // The control: without confinement everything must succeed, or a refusal later would prove nothing.
    const free = await attempts("unconfined", command);
    const unproven = Object.entries(free).filter(([, got]) => got !== "ok");
    if (unproven.length) return cannot(`control failed without confinement: ${unproven.map((u) => u.join("=")).join(", ")}`);
    await rm(join(outside, "written"));
    await rm(join(toolDir, "written"));

    const held = await attempts("confined", await confinedArgv(deps, spec, command));
    const through = MUST_FAIL.filter((name) => held[name] === "ok" || held[name] === "TimeoutError");
    if (through.length) return cannot(`not refused: ${through.join(", ")}`);
    if (held.work !== "ok") return cannot(`the work folder is not usable: ${held.work}`);
    return { ok: true };
  } finally {
    server?.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}

/** How long a failure that may be passing (a timeout, a program that would not start) is believed. */
export const RETRY_MS = 5 * 60_000;

interface Cached { result: Promise<CheckResult>; until: number }
const cache = new WeakMap<SpawnFn, Map<string, Cached>>();

/** Proves on this computer that the confinement holds. A pass and "already-confined" last as long as the process. */
export function selfCheck(deps: ToolboxDeps): Promise<CheckResult> {
  const key = `${deps.platform} ${deps.runtime}`;
  const known = cache.get(deps.spawn) ?? new Map<string, Cached>();
  cache.set(deps.spawn, known);
  const cached = known.get(key);
  if (cached && deps.now() < cached.until) return cached.result;
  const result = probe(deps).catch((err) => cannot(`self-check on ${deps.platform}: ${err instanceof Error ? err.message : String(err)}`));
  const entry: Cached = { result, until: Infinity };
  known.set(key, entry);
  return result.then((r) => {
    if (!r.ok && r.reason === "cannot-confine") entry.until = deps.now() + RETRY_MS;
    return r;
  });
}
