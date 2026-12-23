// The throw-away home the measurement runs in: 12 projects, 60 chats, 12 schedules, and a host and dashboard of its own on its own port.
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { projectKeyOf } from "../../src/host/pins.ts";

const PROJECTS = 12;
const CHATS = 60;
const SCHEDULES = 12;
const HOUR = 3_600_000;
const START_MS = 60_000;

export interface World { url: string; /** The chat the runner fills. */ long: string; /** A chat of two messages. */ short: string; /** The folder of both. */ root: string; stop: () => Promise<void> }

/** Writes the made-up home under `dir` and returns the ids of the two chats used. */
function seed(dir: string, claudeDir: string, cmHome: string): { long: string; short: string; root: string } {
  const now = Date.now();
  const cwds = Array.from({ length: PROJECTS }, (_, i) => join(dir, "home", "Projects", `project-${i + 1}`));
  const managers = Array.from({ length: CHATS }, (_, i) => {
    const id = crypto.randomUUID();
    const cwd = cwds[i < 2 ? 0 : i % PROJECTS]!;
    const at = new Date(now - (i + 1) * HOUR).toISOString();
    const folder = join(claudeDir, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
    const transcriptPath = join(folder, `${id}.jsonl`);
    const line = (type: string, message: object) => `${JSON.stringify({ type, sessionId: id, cwd, gitBranch: "main", version: "2.5.4", timestamp: at, uuid: crypto.randomUUID(), message })}\n`;
    mkdirSync(folder, { recursive: true });
    mkdirSync(cwd, { recursive: true });
    writeFileSync(transcriptPath, line("user", { role: "user", content: `Request ${i + 1}` }) + line("assistant", {
      id: `msg_seed_${i}`, model: "claude-opus-5-6", role: "assistant", type: "message", stop_reason: "end_turn", usage: { input_tokens: 20, output_tokens: 70 }, content: [{ type: "text", text: "Done." }],
    }));
    const key = projectKeyOf(cwd);
    return { id, cwd, projectKey: key, brainKey: key, agent: "manager", mode: "chat", pinned: false, status: "suspended", transcriptPath, createdAt: at, lastEventAt: at, pid: null, exit: null, restarts: [], workspace: true, title: `Request ${i + 1}` };
  });
  const jobs = Array.from({ length: SCHEDULES }, (_, i) => ({
    id: `j${i + 1}`, type: "schedule", agent: "coder", project: cwds[i % PROJECTS], brief: "Check the build", schedule: { every: 1_440, tz: "UTC" }, caps: { maxRuns: 100, maxRuntimeMin: 30, usdPerDay: 5, failPause: 3 },
    expiresAt: new Date(now + 1_000 * HOUR).toISOString(), status: "active", runs: 1, failStreak: 0, nextDueAt: new Date(now + 20 * HOUR).toISOString(), lastRunId: `r${i + 1}`, createdBy: "owner",
    approvedAt: new Date(now).toISOString(), createdAt: new Date(now).toISOString(), updatedAt: new Date(now).toISOString(),
  }));
  mkdirSync(join(cmHome, "host"), { recursive: true, mode: 0o700 });
  mkdirSync(join(cmHome, "jobs"), { recursive: true, mode: 0o700 });
  writeFileSync(join(cmHome, "host", "state.json"), JSON.stringify({ version: 1, managers, pins: {} }));
  writeFileSync(join(cmHome, "jobs", "jobs.json"), JSON.stringify({ nextId: SCHEDULES + 1, nextRunId: SCHEDULES + 1, items: jobs }));
  return { long: managers[0]!.id, short: managers[1]!.id, root: cwds[0]! };
}

/** Starts the binary `bin` in a fresh home under `dir`; nothing of the owner's home, port or Claude is used. */
export async function startWorld(bin: string, dir: string, port: number): Promise<World> {
  rmSync(dir, { recursive: true, force: true });
  const home = join(dir, "home");
  const claudeDir = join(home, ".claude");
  const cmHome = join(dir, "cm");
  const tmp = join(dir, "tmp");
  for (const d of [claudeDir, cmHome, tmp]) mkdirSync(d, { recursive: true });
  const ids = seed(dir, claudeDir, cmHome);
  // Named one by one: nothing of the caller's environment (keys, sessions) reaches the copy.
  const env = {
    PATH: process.env.PATH ?? "", TMPDIR: tmp, LANG: "en_US.UTF-8", SHELL: "/bin/sh", HOME: home, CLAUDE_CONFIG_DIR: claudeDir, CLAUDE_MANAGER_HOME: cmHome,
    CLAUDE_MANAGER_DEV_POLICY: "1", CLAUDE_MANAGER_CLAUDE_BIN: resolve(import.meta.dir, "perf.claude.ts"),
  };
  const log = join(dir, "dashboard.log");
  const run = async (...args: string[]) => {
    const p = Bun.spawn([bin, ...args], { cwd: home, env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const [code, text] = [await p.exited, `${await new Response(p.stdout).text()}${await new Response(p.stderr).text()}`];
    appendFileSync(log, `$ ${args.join(" ")} (exit ${code})\n${text}`);
    return code;
  };
  if ((await run("host", "start")) !== 0) throw new Error(`the copy's host did not start; see ${log}`);
  const dash = Bun.spawn([bin, "dashboard", "--port", String(port)], { cwd: home, env, stdin: "ignore", stdout: Bun.file(join(dir, "dashboard.out.log")), stderr: Bun.file(join(dir, "dashboard.err.log")) });
  const url = `http://127.0.0.1:${port}`;
  const stop = async () => { dash.kill("SIGTERM"); await dash.exited; await run("host", "stop"); };
  for (const end = Date.now() + START_MS; ; await Bun.sleep(300)) {
    const ok = await fetch(url).then((r) => r.ok, () => false); // refused until it listens
    if (ok) return { url, ...ids, stop };
    if (Date.now() > end || dash.exitCode !== null) { await stop(); throw new Error(`the copy's dashboard did not answer on ${url}; see ${dir}`); }
  }
}
