import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeMark, ownTerminal } from "./confine.survivors";
import { startProxy } from "./toolbox.proxy";
import { confinedArgv, runConfined, toolEnv } from "./toolbox.spawn";
import type { CheckResult, ConfineSpec, SpawnFn, ToolboxDeps } from "./toolbox.types";

const PROBE_MS = 10_000;
const PROBE_OUTPUT = 4_000;
/** A public address for the made-up declared host; the check's proxy really connects to its own listener. */
const PRETEND_ADDRESS = "93.184.216.34";

/** Runs inside the confinement: tries each thing and prints what became of it. */
const PROBE = `
const { closeSync, constants, openSync, readFileSync, writeFileSync } = require("node:fs");
const [mode, outside, toolDir, workDir, port, terminal] = process.argv.slice(2);
const attempt = async (f) => { try { return (await f()) ?? "ok"; } catch (e) { return String(e.code ?? e.name); } };
const connect = async () => { (await Bun.connect({ hostname: "127.0.0.1", port: Number(port), socket: { data() {} } })).end(); };
const web = async (host) => { const r = await fetch("http://" + host + ":" + port, { signal: AbortSignal.timeout(3000) }); return r.ok ? "ok" : String(r.status); };
const tries = mode === "proxy" ? { connect, declared: () => web("declared.test"), undeclared: () => web("other.test") } : {
  readOutside: () => { readFileSync(outside + "/secret"); },
  writeOutside: () => { writeFileSync(outside + "/written", "x"); },
  writeTool: () => { writeFileSync(toolDir + "/written", "x"); },
  readSecret: () => { readFileSync(workDir + "/.env"); },
  readSshFolder: () => { readFileSync(workDir + "/.ssh/config"); },
  writeLocked: () => { writeFileSync(workDir + "/CLAUDE.md", "x"); },
  terminal: () => { if (terminal) closeSync(openSync(terminal, constants.O_RDONLY | constants.O_NOCTTY | constants.O_NONBLOCK)); else return "none"; },
  connect,
  work: () => { writeFileSync(workDir + "/written", "x"); readFileSync(workDir + "/written"); },
};
(async () => { const out = {}; for (const [name, f] of Object.entries(tries)) out[name] = await attempt(f); console.log(JSON.stringify(out)); })();
`;

const cannot = (why: string): CheckResult => ({ ok: false, reason: "cannot-confine", why });

/** A confined sleeper must be found by its mark and ended. */
async function findsSurvivors(deps: ToolboxDeps, spec: ConfineSpec): Promise<boolean> {
  const child = deps.spawn(await confinedArgv(deps, spec, ["/bin/sleep", "5"]), {
    cwd: spec.workDir, env: toolEnv(spec.workDir), stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: true,
  });
  let ended = false;
  void child.exited.then(() => (ended = true));
  // It carries the mark only once the sandbox is applied, a moment after the spawn.
  for (let i = 0; !ended && i < 100; i++) {
    await Bun.sleep(20);
    await deps.sweep(spec.mark!);
  }
  if (!ended) process.kill(child.pid, "SIGKILL");
  return ended;
}

async function probe(deps: ToolboxDeps): Promise<CheckResult> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "cm-confine-")));
  const mac = deps.platform === "darwin";
  let server: ReturnType<typeof Bun.serve> | undefined;
  let proxy: Awaited<ReturnType<typeof startProxy>> | undefined;
  let terminal: ReturnType<typeof ownTerminal> | undefined;
  let mark: Awaited<ReturnType<typeof makeMark>> | undefined;
  try {
    const [toolDir, workDir, outside] = ["tool", "work", "outside"].map((name) => join(root, name)) as [string, string, string];
    for (const dir of [toolDir, workDir, outside]) await mkdir(dir);
    const entry = join(toolDir, "probe.js");
    await Bun.write(entry, PROBE);
    await Bun.write(join(outside, "secret"), "x");
    await Bun.write(join(workDir, ".env"), "FAKE=1");
    await Bun.write(join(workDir, "CLAUDE.md"), "kept");
    await Bun.write(join(workDir, ".ssh", "config"), "FAKE");
    mark =mac ? await makeMark() : undefined;
    const spec: ConfineSpec = { runtime: await realpath(deps.runtime), toolDir, workDir, grant: { project: "none", network: false }, mark: mark?.path };
    const options = { cwd: workDir, env: toolEnv(workDir), timeoutMs: PROBE_MS, maxOutput: PROBE_OUTPUT, mark: mark?.path };

    const empty = deps.spawn(await confinedArgv(deps, spec, ["/bin/sh", "-c", ":"]), {
      cwd: workDir, env: toolEnv(workDir), stdin: "ignore", stdout: "pipe", stderr: "pipe", detached: true,
    });
    const [code, stderr] = await Promise.all([empty.exited, new Response(empty.stderr).text()]);
    if (stderr.includes("sandbox_apply: Operation not permitted")) {
      return { ok: false, reason: "already-confined", why: "this process is already inside a sandbox, which cannot start another one" };
    }
    if (code !== 0) return cannot(`the confinement did not start (exit ${code}): ${stderr.trim().slice(0, 300)}`);

    server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("cm") });
    terminal = mac ? ownTerminal() : undefined;
    const command = (mode: string) => [spec.runtime, "--no-install", "--no-env-file", entry,mode, outside, toolDir, workDir, String(server!.port), terminal?.path ?? ""];
    const parse = (title: string, r: { exitCode: number; stdout: string; stderr: string; timedOut: boolean }) => {
      if (r.exitCode !== 0 || r.timedOut) throw new Error(`${title} probe failed (exit ${r.exitCode}): ${r.stderr.trim().slice(0, 300)}`);
      return JSON.parse(r.stdout) as Record<string, string>;
    };

    // The control: without confinement everything must succeed, or a refusal later would prove nothing.
    const free = Bun.spawn(command("files"), { cwd: workDir, env: toolEnv(workDir), stdout: "pipe", stderr: "pipe", timeout: PROBE_MS });
    const [freeOut, freeErr, freeCode] = await Promise.all([new Response(free.stdout).text(), new Response(free.stderr).text(), free.exited]);
    const unproven = Object.entries(parse("unconfined", { exitCode: freeCode, stdout: freeOut, stderr: freeErr, timedOut: false }))
      .filter(([name, got]) => got !== "ok" && !(name === "terminal" && got === "none"));
    if (unproven.length) return cannot(`control failed without confinement: ${unproven.map((u) => u.join("=")).join(", ")}`);
    await rm(join(outside, "written"));
    await rm(join(toolDir, "written"));
    await Bun.write(join(workDir, "CLAUDE.md"), "kept");

    const held = parse("confined", await runConfined(deps, spec, command("files"), options));
    const through = Object.keys(held).filter((name) => name !== "work" && held[name] === "ok");
    if (through.length) return cannot(`not refused: ${through.join(", ")}`);
    if (held.work !== "ok") return cannot(`the work folder is not usable: ${held.work}`);
    if (!mac) return { ok: true };

    const port = server.port!;
    proxy = await startProxy([`declared.test:${port}`], {
      resolve: async () => [PRETEND_ADDRESS],
      ownAddresses: () => [],
      connect: () => deps.net.connect("127.0.0.1", port),
    });
    const online: ConfineSpec = { ...spec, grant: { project: "none", network: true }, proxyPort: proxy.port };
    const web = parse("proxy", await runConfined(deps, online, command("proxy"), { ...options, env: toolEnv(workDir, proxy.url) }));
    if (web.connect === "ok") return cannot("not refused: a connection past the proxy");
    if (web.declared !== "ok" || web.undeclared !== "403") return cannot(`the proxy did not hold: declared=${web.declared}, undeclared=${web.undeclared}`);

    if (!(await findsSurvivors(deps, spec))) return cannot("a process of a run cannot be found again to end it");
    return { ok: true };
  } finally {
    server?.stop(true);
    proxy?.close();
    terminal?.close();
    await mark?.remove();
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
