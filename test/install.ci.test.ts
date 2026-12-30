import { expect, test } from "bun:test";
import { UPDATE_TEST_ENV } from "../src/update/update.config.ts";
import { releaseNotes } from "../src/update/update.notes.ts";
import { fetchLatestRelease } from "../src/update/update.service.ts";
import { apiPath, DEFAULT_REPO, filePath, type ReleaseServer, serveReleases } from "../scripts/ci.release.serve.ts";
import { type Case, CASES, noClaude } from "../scripts/install.ci.cases.ts";
import { type Dashboard, type Env, loginEnv, type Machine, placesOf, type Ran } from "../scripts/install.ci.machine.ts";
import { CASE_MS, main } from "../scripts/install.ci.ts";

const TOKEN = "ab".repeat(32), OLD = "3.35.0", NEW = "3.36.0", HOME = "/home/me", TEMP = "/tmp/runner";
const GITHUB: Env = { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted", RUNNER_TEMP: TEMP, GITHUB_STEP_SUMMARY: "/summary", GITHUB_TOKEN: "ghs_secret", PATH: "/usr/bin", HOME };
const { live, link, app } = placesOf({ platform: "linux", home: HOME });
const CLAUDE = `${HOME}/.local/bin/claude`;

/** A Linux machine on which the install command does what `setup ready` promises. `flaw` bends one thing of it. */
function madeUp(flaw: { command?: (w: World) => void; keepsHand?: boolean; ms?: number } = {}, env: Env = GITHUB) {
  const w: World = { files: new Set(["/run/user/1000/bus"]), written: new Map(), said: [], commands: [], installed: null, broken: false, service: false, boards: [], roots: [], limit: null, clock: 0, pid: 100 };
  const board = (version: string) => { w.boards = [{ pid: ++w.pid, port: 5757, startedAt: new Date(w.clock + w.pid).toISOString(), version }]; };
  const asked = new Map<string, number>();
  const server: ReleaseServer = { base: "http://release", port: 1, add: async () => {}, latest: () => {}, count: (p) => asked.get(p) ?? 0, stop: async () => {} };
  const ran = (out = "", code = 0, ms = 10): Ran => { w.clock += ms; return { code, out, late: false, ms }; };

  const install = (version: string, download: boolean): Ran => {
    const before = w.installed, path = filePath(`v${version}`, "claude-manager-linux-x64");
    if (download) asked.set(path, (asked.get(path) ?? 0) + 1);
    const lost = !w.service || !w.boards.length || before !== version || w.broken;
    for (const f of [live, link!, app, CLAUDE]) w.files.add(f);
    Object.assign(w, { installed: version, broken: false, service: true });
    if (lost) board(version);
    if (!flaw.keepsHand) w.endHand?.();
    flaw.command?.(w);
    return ran(`${before && before !== version ? `Updating ${before} -> ${version}\n` : ""}claude-manager ${version} is ready.\nDashboard: http://127.0.0.1:5757\nIt starts by itself.\n${TOKEN}`, 0, flaw.ms ?? 1_000);
  };
  const program = (args: string): Ran => {
    if (args === "service status --json") return ran(JSON.stringify({ installed: w.service, running: w.service && w.boards.length > 0, ...(w.service && w.boards[0] && { pid: w.boards[0].pid }) }));
    if (args === "service install") w.service = true;
    if (args === "service stop") w.boards = [];
    if (args === "service uninstall") { w.boards = []; w.service = false; }
    if (args === "uninstall --purge-data") { w.installed = null; w.limit = null; w.roots = []; for (const f of [live, link!, app]) w.files.delete(f); }
    if (args.startsWith("config set")) w.limit = 13;
    if (args.startsWith("config get")) return ran(JSON.stringify({ setting: { value: w.limit } }));
    return ran();
  };
  const mac: Machine = {
    env, platform: "linux", arch: "x64", uid: 1000, home: HOME,
    async run(cmd, o) {
      const line = cmd.join(" ");
      w.commands.push(line);
      if (o.env) expect(Object.keys(o.env).filter((k) => k.startsWith("GITHUB_"))).toEqual([]);
      if (line.includes("https://github.com")) return install(OLD, false);
      if (line.includes("http://release")) return install(NEW, w.installed !== NEW || w.broken);
      if (line === `${live} -v`) return w.installed && !w.broken ? ran(`${w.installed}\n`) : ran("damaged", 126);
      if (line === `${CLAUDE} --version`) return ran("2.1.0 (Claude Code)");
      if (cmd[0] === "sudo" && cmd[2] === "mv") { w.files.delete(cmd[3]!); w.files.add(cmd[4]!); return ran(); }
      if (cmd[0] === live || cmd[0]!.startsWith(TEMP)) return program(cmd.slice(1).join(" "));
      return ran(cmd[0] === "id" ? "me\n" : "");
    },
    async start() {
      board(w.installed!);
      let over = false;
      const mine = w.boards[0]!;
      w.endHand = () => { over = true; w.boards = w.boards.filter((b) => b !== mine); };
      return { ended: () => over, out: async () => "started" };
    },
    async api(_method, path) {
      if (!w.boards.length) return null;
      if (path === "/api/session") return { status: 200, body: { version: w.boards[0]!.version } };
      if (path === "/api/workspace/open") { w.roots = [{ openedAt: "then" }]; return { status: 200, body: { openedAt: "then" } }; }
      return { status: 200, body: { roots: w.roots } };
    },
    dashboards: async () => w.boards,
    exists: async (p) => w.files.has(p),
    read: async (p) => (p.endsWith("package.json") ? '{\n  "version": "3.35.0"\n}' : null),
    write: async (p, text) => void w.written.set(p, text),
    append: async (p, text) => void w.written.set(p, (w.written.get(p) ?? "") + text),
    mkdir: async () => {},
    rename: async () => {},
    remove: async (p) => void w.files.delete(p),
    halve: async () => { w.broken = true; },
    now: () => w.clock,
    sleep: async (ms) => void (w.clock += ms),
    say: (text) => void w.said.push(text),
  };
  return { w, mac, go: (cases: readonly Case[] = CASES) => main(mac, { cases, serve: () => server }) };
}
interface World {
  files: Set<string>; written: Map<string, string>; said: string[]; commands: string[];
  installed: string | null; broken: boolean; service: boolean; boards: Dashboard[]; roots: { openedAt: string }[]; limit: number | null;
  clock: number; pid: number; endHand?: () => void;
}
const only = (...n: number[]) => CASES.filter((c) => n.includes(c.n));
const summaryOf = (w: World) => w.written.get("/summary") ?? "";

test("anywhere but on a machine of GitHub's it refuses with one sentence and touches nothing", async () => {
  for (const env of [{}, { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "self-hosted" }, { RUNNER_ENVIRONMENT: "github-hosted" }]) {
    const { w, go } = madeUp({}, env);
    expect(await go()).toBe(1);
    expect(w.said).toHaveLength(1);
    expect(w.said[0]).toStartWith("This runs only on a machine of GitHub's own");
    expect([w.commands.length, w.written.size]).toEqual([0, 0]);
  }
});

test("all six cases pass on a machine where the command keeps its promise", async () => {
  const { w, go } = madeUp();
  const code = await go();
  expect(w.said.filter((s) => s.startsWith("::error::"))).toEqual([]);
  expect(code).toBe(0);
  expect(summaryOf(w).match(/\| passed \|/g)).toHaveLength(6);
  expect([...w.written].find(([p]) => p.endsWith("package.json"))?.[1]).toContain(`"version": "${NEW}"`);
});

test("a Claude Code of the image is put aside and told", async () => {
  const { w, go } = madeUp();
  w.files.add("/usr/bin/claude");
  expect(await go(only(1))).toBe(0);
  expect(w.commands).toContain("sudo -n mv /usr/bin/claude /usr/bin/claude.aside");
  expect(w.said.join("\n")).toContain("already has Claude Code at /usr/bin/claude");
});

test("a Claude Code that claude.ai refuses is a failure with its own name", async () => {
  const { w, mac, go } = madeUp({ command: (x) => void x.files.delete(CLAUDE) });
  const run = mac.run;
  mac.run = async (cmd, o) => {
    const r = await run(cmd, o);
    return cmd.join(" ").includes("http://release") ? { ...r, out: `Claude Code is not here yet: installing it\ncurl: (22) The requested URL returned error: 403\n${r.out}` } : r;
  };
  expect(await go(only(1))).toBe(1);
  expect(summaryOf(w)).toContain("| `Claude Code could not be downloaded: HTTP 403` |");
  // Windows PowerShell's words, a machine without the net, and a download that went well.
  expect(noClaude("Claude Code is not here yet\nirm : The remote server returned an error: (403) Forbidden.")).toBe("Claude Code could not be downloaded: HTTP 403");
  expect(noClaude("Claude Code is not here yet\ncurl: (6) Could not resolve host: claude.ai")).toBe("Claude Code could not be downloaded: curl: (6) Could not resolve host: claude.ai");
  expect(noClaude("curl: (22) The requested URL returned error: 500\nClaude Code is not here yet\nClaude Code could not be installed (exit 1). Install it with: x")).toBe("Claude Code was not installed: Claude Code could not be installed (exit 1). Install it with: x");
});

test("on Windows the line is the README's, in Windows PowerShell 5.1", async () => {
  const { w, mac, go } = madeUp();
  await go(only(2));
  expect(w.commands.some((c) => c.startsWith("sh -c curl -fsSL http://release/"))).toBe(true);
  const windows = madeUp();
  Object.assign(windows.mac, { platform: "win32", home: "C:\\Users\\me" });
  await windows.go(only(2));
  const lines = windows.w.commands.filter((c) => c.includes("install.ps1"));
  expect(lines.length).toBeGreaterThan(0);
  expect(lines.every((c) => c === `powershell.exe -NoProfile -Command irm http://release/${DEFAULT_REPO}/releases/latest/download/install.ps1 | iex`)).toBe(true);
  expect(mac.platform).toBe("linux");
});

test("a failed case keeps its evidence, the next ones run, and the summary says what was expected", async () => {
  const { w, go } = madeUp({ ms: 16_000 });
  expect(await go()).toBe(1);
  const table = summaryOf(w);
  expect(table.match(/\*\*failed\*\*/g)).toHaveLength(1);
  expect(table).toContain("| 2. all is well already | **failed** | 16.0 s | nothing downloaded, the same dashboard process, at most 15 s | `it took 16.0 s, more than 15 s` |");
  for (const n of [1, 2, 3, 4, 5, 6]) expect(w.written.has(`${TEMP}/install-ci/case-${n}.txt`)).toBe(true);
  expect(w.written.get(`${TEMP}/install-ci/case-2.txt`)).toContain("it took 16.0 s");
});

test("no token and nothing of the job's environment lands in what is kept", async () => {
  const { w, go } = madeUp();
  await go();
  const kept = [...w.written.values()].join("\n");
  expect(kept).toContain("[token]");
  expect(kept).not.toContain(TOKEN);
  expect(kept).not.toContain("ghs_secret");
});

test("no case ran: exit 1, and it says so", async () => {
  const none = madeUp();
  expect(await none.go([])).toBe(1);
  expect(summaryOf(none.w)).toContain("No case ran");
  const { w, mac, go } = madeUp();
  const run = mac.run;
  mac.run = async (cmd, o) => (cmd[0] === "bun" ? { code: 1, out: "no build", late: false, ms: 1 } : run(cmd, o));
  expect(await go()).toBe(1);
  expect(w.said.at(-1)).toMatch(/^::error::No case ran: .*no build/);
});

test("a case without time left is failed, not skipped", async () => {
  const slow: Case = { n: 1, name: "slow", expected: "-", work: async (t) => t.mac.sleep(CASE_MS * 6) };
  const { w, go } = madeUp();
  expect(await go([slow, { ...slow, n: 2 }])).toBe(1);
  expect(summaryOf(w)).toContain("not run: the time of the whole trial was used up");
});

test("the same pid with another start is another process", async () => {
  const { w, go } = madeUp({ command: (x) => { if (x.commands.filter((c) => c.includes("http://release")).length === 2) x.boards = x.boards.map((b) => ({ ...b, startedAt: "2099-01-01T00:00:00.000Z" })); } });
  expect(await go(only(1, 2))).toBe(1);
  expect(summaryOf(w)).toMatch(/2\. all is well already \| \*\*failed\*\*.*the dashboard was (\d+)@\S+ and is now \1@2099/);
});

test("a dashboard started by hand that stays is a failure", async () => {
  const { w, go } = madeUp({ keepsHand: true });
  expect(await go(only(5))).toBe(1);
  expect(summaryOf(w)).toContain("the dashboard started by hand still runs");
});

test("a leftover cannot make a case pass", async () => {
  const first = madeUp();
  first.w.files.add(app);
  expect(await first.go(only(1))).toBe(1);
  expect(summaryOf(first.w)).toContain("this machine is not a fresh one");
  expect(first.w.commands.some((c) => c.includes("http://release"))).toBe(false);
  // The case before left everything broken: the command puts it in order first, and then the case makes its own damage.
  const last = madeUp();
  last.w.files.add(live);
  expect(await last.go(only(6))).toBe(0);
  expect(last.w.commands.filter((c) => c.includes("http://release"))).toHaveLength(2);
});

test("a person's terminal has nothing of the job, and on Linux its own systemd", () => {
  const env = { ...GITHUB, CI: "true", SUDO_USER: "x", CLAUDECODE: "1", PSModulePath: "C:\\7", LANG: "C" };
  expect(loginEnv({ env, platform: "linux", uid: 7 })).toEqual({ PATH: "/usr/bin", HOME, PSModulePath: "C:\\7", LANG: "C", XDG_RUNTIME_DIR: "/run/user/7", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/7/bus" });
  expect(loginEnv({ env, platform: "win32", uid: 0 })).toEqual({ PATH: "/usr/bin", LANG: "C" });
});

test("the release server: latest follows the switch, an unknown file is 404 and counted", async () => {
  const server = serveReleases();
  try {
    await server.add("v1.0.0", "tool", new Blob(["old"]));
    await server.add("v2.0.0", "tool", new Blob(["new"]), { "install.ps1": new Blob(["script"]) });
    const latest = `/${DEFAULT_REPO}/releases/latest`, get = (path: string) => fetch(`${server.base}${path}`, { redirect: "manual" });
    expect((await get(latest)).headers.get("location")).toEndWith("/releases/tag/v1.0.0");
    expect(await (await get(`${latest}/download/tool`)).text()).toBe("old");
    expect((await get(`${latest}/download/install.ps1`)).status).toBe(404);
    server.latest("v2.0.0");
    expect((await get(latest)).headers.get("location")).toEndWith("/releases/tag/v2.0.0");
    expect(await (await get(`${latest}/download/tool`)).text()).toBe("new");
    expect(await (await get(`${latest}/download/install.ps1`)).text()).toBe("script");
    const digest = new Bun.CryptoHasher("sha256").update("old").digest("hex");
    expect(await (await get(filePath("v1.0.0", "SHA256SUMS"))).text()).toBe(`${digest}  tool\n`);
    const missing = filePath("v2.0.0", "nothing");
    expect((await get(missing)).status).toBe(404);
    expect([server.count(missing), server.count(missing, "HEAD"), server.count(`${latest}/download/tool`, "GET")]).toEqual([1, 0, 2]);
    expect(() => server.latest("v9")).toThrow("there is no release v9");
  } finally {
    await server.stop();
  }
});

test("the updater itself understands the release server's API answer, and its text has titles", async () => {
  const server = serveReleases(), flag = process.env[UPDATE_TEST_ENV];
  process.env[UPDATE_TEST_ENV] = "1"; // only so may an update come from this machine
  try {
    await server.add("v1.0.0", "tool", new Blob(["old"]));
    await server.add("v2.0.0", "tool", new Blob(["newer"]));
    server.latest("v2.0.0");
    const latest = await fetchLatestRelease({ api: server.base, repo: DEFAULT_REPO, download: server.base });
    expect(latest).toMatchObject({ tag: "v2.0.0", sizes: { tool: 5 } });
    expect(releaseNotes(latest.body)).toEqual([{ kind: "new", title: "Trial release v2.0.0", text: "made on this machine to try an update" }]);
    expect(server.count(apiPath())).toBe(1);
  } finally {
    if (flag === undefined) delete process.env[UPDATE_TEST_ENV];
    else process.env[UPDATE_TEST_ENV] = flag;
    await server.stop();
  }
});
