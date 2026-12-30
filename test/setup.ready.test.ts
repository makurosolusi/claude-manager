import { expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import pkg from "../package.json" with { type: "json" };
import { CliError } from "../src/cli.error.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { liveBinPath } from "../src/install/live.binary.ts";
import { hookCommand } from "../src/policy/policy.hook.ts";
import { setupCommand } from "../src/setup/setup.command.ts";
import { type ReadyOptions, setupReady } from "../src/setup/setup.ready.ts";
import type { ReadyDeps } from "../src/setup/setup.ready.deps.ts";
import { LAUNCHCTL_RUNNING, fakeDeps } from "./service.fake.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

const ctx = useTempHome();
// The fake supervisor answers as launchd, whose unit paths are Unix ones.
const unix = posixOnly("a fake launchd");
const PORT = 41700;
const SERVICE_PID = 4242; // the pid LAUNCHCTL_RUNNING reports
const HAND_PID = 999;

interface World {
  setupOk: boolean;
  claude: string | undefined;
  installerCode: number;
  running: boolean;
  alone: boolean;
  /** A dashboard started by hand: its version and open terminals; undefined when none. */
  hand?: { version: string; shells: number | null };
  busy: Set<number>;
  serviceFails: boolean;
  silent: boolean;
}

/** A computer made of fakes; `calls` records everything that would have changed it. */
function world(over: Partial<World> = {}, deps: Partial<ReadyDeps> = {}) {
  const w: World = { setupOk: false, claude: "/opt/claude", installerCode: 0, running: false, alone: false, busy: new Set(), serviceFails: false, silent: false, ...over };
  const calls: string[] = [];
  const said: string[] = [];
  const binary = join(ctx.home, "download", "claude-manager");
  mkdirSync(dirname(binary), { recursive: true });
  writeFileSync(binary, `program ${pkg.version}`);
  const { deps: service } = fakeDeps();
  service.run = async (argv) => {
    if (argv[1] === "print") return w.running ? { code: 0, stdout: LAUNCHCTL_RUNNING, stderr: "" } : { code: 113, stdout: "", stderr: "not loaded" };
    calls.push(`launchctl ${argv[1]}`);
    if (w.serviceFails) return { code: 5, stdout: "", stderr: "Bootstrap failed: 5" };
    w.running = argv[1] !== "bootout";
    return { code: 0, stdout: "", stderr: "" };
  };
  const all: ReadyDeps = {
    binary,
    platform: "darwin",
    env: {},
    isTTY: true,
    say: (l) => void said.push(l),
    assertAwake: async () => {},
    claudeSetupOk: async () => w.setupOk,
    installSetup: async (bin) => {
      calls.push("installSetup");
      seedLive(bin, pkg.version);
      w.setupOk = true;
      return { dashboardLine: null };
    },
    findClaude: async () => w.claude,
    runInstaller: async (argv) => {
      calls.push(`installer ${argv[0]}`);
      if (w.installerCode === 0) w.claude = "/opt/claude";
      return w.installerCode;
    },
    service,
    dashboards: () => (w.hand ? [{ pid: HAND_PID, port: PORT, startedAt: "2026-12-30T00:00:00Z", version: w.hand.version, agentSession: null }] : []),
    alive: (pid) => pid === SERVICE_PID || (pid === HAND_PID && !!w.hand),
    stop: (pid) => {
      calls.push(`stop ${pid}`);
      w.hand = undefined;
    },
    openShells: async () => w.hand!.shells,
    portFree: async (p) => !w.busy.has(p),
    probe: async (p) => {
      if (w.silent) return null;
      if (w.hand) return w.hand.version;
      return (w.running || w.alone) && !w.busy.has(p) ? pkg.version : null;
    },
    startAlone: async () => {
      calls.push("startAlone");
      w.alone = true;
    },
    browse: (url) => void calls.push(`browse ${url}`),
    lastLogLine: () => "error: boom",
    waitMs: 20,
    pollMs: 1,
    stopWaitMs: 20,
    ...deps,
  };
  writeFileSync(join(mkdirp(ctx.app), "config.json"), JSON.stringify({ dashboardPort: PORT }));
  const run = (opts: ReadyOptions = {}) => setupReady(opts, all);
  return { w, calls, said, binary, deps: all, run };
}

const mkdirp = (dir: string) => (mkdirSync(dir, { recursive: true }), dir);

function seedLive(from: string, version: string) {
  mkdirp(dirname(liveBinPath()));
  copyFileSync(from, liveBinPath());
  const sha256 = new Bun.CryptoHasher("sha256").update(`program ${pkg.version}`).digest("hex");
  writeFileSync(join(dirname(liveBinPath()), "live.json"), JSON.stringify({ version, sha256 }));
}

const URL_ = `http://127.0.0.1:${PORT}`;
const closing = (lines: string[]) => lines.slice(-3);

unix.test("fresh machine: setup, service installed and running, address, exit ok, browser opened", async () => {
  const t = world();
  const { result, lines } = await t.run();
  expect(result).toMatchObject({ ok: true, updatedFrom: null, url: URL_, service: "running", claude: "found", notes: [], errors: {} });
  expect(t.calls).toContain("installSetup");
  expect(t.calls).toContain("launchctl bootstrap");
  expect(t.calls).not.toContain("startAlone");
  expect(t.calls).toContain(`browse ${URL_}`);
  expect(lines).toEqual([`claude-manager ${pkg.version} is ready.`, `Dashboard: ${URL_}`, "It starts by itself when you log in."]);
});

unix.test("an older version installed is named as updated from", async () => {
  const t = world();
  seedLive(t.binary, "1.0.0");
  const { result, lines } = await t.run();
  expect(result.updatedFrom).toBe("1.0.0");
  expect(closing(lines)[0]).toBe(`claude-manager ${pkg.version} is ready (updated from 1.0.0).`);
});

unix.test("running it again writes nothing and restarts nothing", async () => {
  const t = world();
  await t.run();
  const unit = join(ctx.home, "Library", "LaunchAgents", "dev.claude-manager.dashboard.plist");
  const before = await Bun.file(unit).text();
  t.calls.length = 0;
  const { result } = await t.run();
  expect(result.ok).toBe(true);
  expect(t.calls).toEqual([]);
  expect(await Bun.file(unit).text()).toBe(before);
});

unix.test("a different program under the same version runs the setup again", async () => {
  const t = world();
  await t.run();
  writeFileSync(t.binary, "rebuilt");
  t.calls.length = 0;
  await t.run();
  expect(t.calls).toContain("installSetup");
});

unix.test("a damaged or missing live file is installed again although live.json still matches", async () => {
  const t = world();
  await t.run();
  for (const damage of [() => writeFileSync(liveBinPath(), "half a prog"), () => rmSync(liveBinPath())]) {
    damage();
    t.calls.length = 0;
    await t.run();
    expect(t.calls).toContain("installSetup");
    expect(await Bun.file(liveBinPath()).text()).toBe(`program ${pkg.version}`);
  }
});

test("a dashboard started without the service runs from the live program, not the downloaded file", () => {
  const t = world();
  seedLive(t.binary, pkg.version);
  // What startDashboard spawns: the install script deletes its download right afterwards.
  expect(hookCommand(t.binary, false, ["dashboard"])).toEqual({ command: liveBinPath(), args: ["dashboard"] });
});

unix.test("a service that is installed but stopped is started", async () => {
  const t = world();
  await t.run();
  t.w.running = false;
  t.calls.length = 0;
  const { result } = await t.run();
  expect(result.service).toBe("running");
  expect(t.calls.some((c) => c.startsWith("launchctl"))).toBe(true);
  expect(t.calls).not.toContain("installSetup");
});

unix.test("our dashboard started by hand with no terminals is stopped and the service takes over", async () => {
  const t = world({ hand: { version: pkg.version, shells: 0 }, busy: new Set([PORT]) }, {});
  t.deps.stop = (pid) => {
    t.calls.push(`stop ${pid}`);
    t.w.hand = undefined;
    t.w.busy.clear();
  };
  t.deps.service.portBusy = async () => t.w.busy.has(PORT);
  const { result } = await t.run();
  expect(t.calls).toContain(`stop ${HAND_PID}`);
  expect(result).toMatchObject({ ok: true, service: "running" });
  expect((await loadConfig()).dashboardPort).toBe(PORT);
  expect(t.calls.some((c) => c.startsWith("browse"))).toBe(false); // a page was served before
});

unix.test("our dashboard started by hand with terminals open is left alone, in one line", async () => {
  for (const [shells, why] of [[2, "2 terminals are open in it"], [null, "cannot say"]] as const) {
    const t = world({ hand: { version: "1.0.0", shells }, busy: new Set([PORT]) });
    const { result } = await t.run();
    expect(result.ok).toBe(true);
    expect(result.notes).toHaveLength(1);
    expect(result.notes[0]).toContain(why);
    expect(t.calls.filter((c) => c !== "installSetup")).toEqual([]);
  }
});

unix.test("a port taken by another program moves the dashboard to the next free one", async () => {
  const t = world({ busy: new Set([PORT, PORT + 1]) });
  const { result } = await t.run();
  expect((await loadConfig()).dashboardPort).toBe(PORT + 2);
  expect(result.url).toBe(`http://127.0.0.1:${PORT + 2}`);
  expect(result.notes).toEqual([`Port ${PORT} is used by another program; the dashboard now uses port ${PORT + 2}`]);
});

unix.test("no service: --no-service, no systemd and sudo start the dashboard on its own and say why", async () => {
  const cases: { opts: ReadyOptions; change?: (d: ReadyDeps) => void; why: string }[] = [
    { opts: { noService: true }, why: "the service was turned off for this run" },
    { opts: {}, change: (d) => void Object.assign(d.service, { platform: "linux", systemd: false }), why: "there is no systemd here" },
    { opts: {}, change: (d) => void (d.env = { SUDO_USER: "bip" }), why: "run it again without sudo" },
  ];
  for (const c of cases) {
    const t = world();
    c.change?.(t.deps);
    const { result, lines } = await t.run(c.opts);
    expect(result).toMatchObject({ ok: true, service: "none" });
    expect(t.calls).toContain("startAlone");
    expect(t.calls.some((x) => x.startsWith("launchctl"))).toBe(false);
    expect(closing(lines)[2]).toBe(`It does not start by itself after a restart: ${c.why}.`);
  }
});

unix.test("Claude Code missing: installed with its installer, said first; a failure is one line and not fatal", async () => {
  const good = world({ claude: undefined });
  expect((await good.run()).result.claude).toBe("installed");
  expect(good.said).toEqual(["Claude Code is not here yet: installing it with its own installer"]);

  const bad = world({ claude: undefined, installerCode: 1 });
  const { result } = await bad.run();
  expect(result).toMatchObject({ ok: true, claude: "missing" });
  expect(result.notes).toEqual(["Claude Code could not be installed (exit 1). Install it with: curl -fsSL https://claude.ai/install.sh | bash"]);
});

unix.test("--no-claude and CLAUDE_MANAGER_NO_CLAUDE run no installer", async () => {
  for (const [opts, env] of [[{ noClaude: true }, {}], [{}, { CLAUDE_MANAGER_NO_CLAUDE: "1" }]] as const) {
    const t = world({ claude: undefined }, { env });
    expect((await t.run(opts)).result.claude).toBe("skipped");
    expect(t.calls.some((c) => c.startsWith("installer"))).toBe(false);
  }
});

unix.test("a dashboard that never answers fails with the last log line", async () => {
  const t = world({ silent: true });
  const { result, lines } = await t.run();
  expect(result.ok).toBe(false);
  expect(result.errors.dashboard).toContain("last log line: error: boom");
  expect(closing(lines)[0]).toBe(`claude-manager ${pkg.version} is not ready.`);
  expect(t.calls.some((c) => c.startsWith("browse"))).toBe(false);
});

unix.test("a failed setup exits 1 and the later steps still run", async () => {
  const t = world({}, { installSetup: async () => { throw new Error("settings.json is not JSON\nstack"); } });
  seedLive(t.binary, "1.0.0");
  const { result } = await t.run();
  expect(result.ok).toBe(false);
  expect(result.errors).toEqual({ setup: "Claude Code setup failed: settings.json is not JSON" });
  expect(t.calls).toContain("launchctl bootstrap");
});

unix.test("sleep mode refuses before anything changes", async () => {
  const t = world({}, { assertAwake: async () => { throw new CliError("sleep mode is on"); } });
  await expect(t.run()).rejects.toThrow("sleep mode is on");
  expect(t.calls).toEqual([]);
  expect(existsSync(liveBinPath())).toBe(false);
});

unix.test("a service that cannot be installed gives its reason and the dashboard starts on its own", async () => {
  const t = world({ serviceFails: true });
  const { result, lines } = await t.run();
  expect(result.ok).toBe(true);
  expect(t.calls).toContain("startAlone");
  expect(result.notes).toHaveLength(1);
  expect(result.notes[0]).toContain("The background service did not start: ");
  expect(closing(lines)[2]).toStartWith("It does not start by itself after a restart: ");
});

unix.test("two runs at once: the second waits and changes nothing", async () => {
  const t = world();
  const [a, b] = await Promise.all([t.run(), t.run()]);
  expect([a.result.ok, b.result.ok]).toEqual([true, true]);
  expect(t.calls.filter((c) => c === "installSetup")).toHaveLength(1);
  expect(t.calls.filter((c) => c === "launchctl bootstrap")).toHaveLength(1);
});

unix.test("the browser stays shut without a terminal, in CI, over ssh and with --no-open; ssh gets the tunnel", async () => {
  const cases: [Partial<ReadyDeps>, ReadyOptions][] = [[{ isTTY: false }, {}], [{ env: { CI: "true" } }, {}], [{ env: { SSH_CONNECTION: "1.1.1.1 5 2.2.2.2 22", USER: "me" } }, {}], [{}, { noOpen: true }]];
  for (const [deps, opts] of cases) {
    const t = world({}, deps);
    const { lines } = await t.run(opts);
    expect(t.calls.some((c) => c.startsWith("browse"))).toBe(false);
    if (deps.env?.SSH_CONNECTION) expect(closing(lines)[1]).toContain(`ssh -N -L ${PORT}:127.0.0.1:${PORT} me@2.2.2.2`);
    t.w.running = false;
  }
});

test("setup lists ready first, on a line the install scripts can find", () => {
  expect(setupCommand.usage).toContain("setup <ready|status|");
  expect(setupCommand.usage).toMatch(/^  ready/m);
});
