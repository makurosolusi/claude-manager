// What `setup ready` must never do: touch another program, replace a newer version, start under sudo, give up too early.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pkg from "../package.json" with { type: "json" };
import { CliError } from "../src/cli.error.ts";
import { liveBinPath } from "../src/install/live.binary.ts";
import { dashboardsDir } from "../src/server/dashboard.registry.ts";
import { type ReadyDeps, defaultReadyDeps } from "../src/setup/setup.ready.deps.ts";
import { ourDashboards } from "../src/setup/setup.ready.registry.ts";
import { withUpdateLock } from "../src/update/update.lock.ts";
import { HAND_PID, PORT, type World, seedLive, world as makeWorld } from "./setup.ready.fake.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

const ctx = useTempHome();
const unix = posixOnly("a fake launchd");
const world = (over: Partial<World> = {}, deps: Partial<ReadyDeps> = {}) => makeWorld(ctx, over, deps);
const stale = () => ({ version: "1.0.0", shells: 0, program: "/usr/bin/vim notes.txt" });
const [major, minor] = pkg.version.split(".").map(Number);
const NEWER = `${major}.${minor! + 1}.0`;
const STILL = "Still starting: reading your chats the first time can take a minute";

unix.test("an entry whose pid is another program's by now is ignored while the service runs", async () => {
  const t = world();
  await t.run();
  t.w.hand = stale();
  t.calls.length = 0;
  const { result } = await t.run();
  expect(result).toMatchObject({ ok: true, service: "running", notes: [], errors: {} });
  expect(t.calls).toEqual([]);
});

unix.test("with the service off or unsupported such an entry does not stop the dashboard from starting", async () => {
  for (const off of [true, false]) {
    const t = world({ hand: stale() });
    if (!off) Object.assign(t.deps.service, { platform: "linux", systemd: false });
    const { result } = await t.run({ noService: off });
    expect(result).toMatchObject({ ok: true, notes: [] });
    expect(t.calls).toContain("startAlone");
    expect(t.calls).not.toContain(`stop ${HAND_PID}`);
  }
});

unix.test("such an entry does not decide which port is asked whether a page was served before", async () => {
  const t = world({ alone: true, hand: { ...stale(), port: PORT + 5 }, busy: new Set([PORT + 5]) });
  await t.run({ noService: true });
  expect(t.calls.some((c) => c.startsWith("browse"))).toBe(false);
});

test("the real command line reader counts a dashboard and not another program", async () => {
  const sleeper = [process.execPath, "-e", "setTimeout(() => {}, 30000)"];
  const other = Bun.spawn(sleeper);
  const ours = Bun.spawn([...sleeper, "claude-manager", "dashboard"]);
  try {
    mkdirSync(dashboardsDir(), { recursive: true });
    for (const { pid } of [other, ours]) {
      writeFileSync(join(dashboardsDir(), `${pid}.json`), JSON.stringify({ pid, port: PORT, startedAt: "2026-12-30T00:00:00Z", version: "1.0.0", agentSession: null }));
    }
    expect(ourDashboards(defaultReadyDeps(false)).map((d) => d.pid)).toEqual([ours.pid]);
  } finally {
    other.kill();
    ours.kill();
    await Promise.all([other.exited, ours.exited]);
  }
}, 30_000);

/** A newer program in place, told apart from this run's by its content. */
function newerLive(binary: string) {
  writeFileSync(binary, "a newer program");
  seedLive(binary, NEWER);
  writeFileSync(binary, `program ${pkg.version}`);
}

unix.test("a newer version in place stays, is waited for and named", async () => {
  for (const env of [{}, { CLAUDE_MANAGER_VERSION: "latest" }]) {
    const t = world({ serves: NEWER }, { env });
    newerLive(t.binary);
    const { result, lines } = await t.run();
    expect(result).toMatchObject({ ok: true, version: NEWER, updatedFrom: null, notes: [`A newer claude-manager (${NEWER}) is already in place and stays`] });
    expect(t.calls).not.toContain("installSetup");
    expect(readFileSync(liveBinPath(), "utf8")).toBe("a newer program");
    expect(lines).toContain(`claude-manager ${NEWER} is ready.`);
    t.w.running = false;
  }
});

unix.test("with a newer version in place an older dashboard answering is not enough", async () => {
  const t = world();
  newerLive(t.binary);
  const { result } = await t.run();
  expect(result.errors.dashboard).toContain(`with version ${NEWER}`);
});

unix.test("a newer dashboard started by hand is not stopped for this older program", async () => {
  const t = world({ hand: { version: NEWER, shells: 0 }, busy: new Set([PORT]) });
  newerLive(t.binary);
  const { result } = await t.run({ noService: true });
  expect(result.ok).toBe(true);
  expect(t.calls).toEqual([]);
});

unix.test("a version the person asked for, or a damaged newer program, is replaced", async () => {
  for (const damaged of [false, true]) {
    const t = world({}, { env: damaged ? {} : { CLAUDE_MANAGER_VERSION: `v${pkg.version}` } });
    newerLive(t.binary);
    if (damaged) writeFileSync(liveBinPath(), "half a prog");
    const { result } = await t.run();
    expect(t.calls).toContain("installSetup");
    expect(result).toMatchObject({ ok: true, version: pkg.version, updatedFrom: NEWER, notes: [] });
    t.w.running = false;
  }
});

unix.test("under sudo nothing is started and silence is no error; the ending says to run it without sudo", async () => {
  const t = world({}, { env: { SUDO_USER: "me" } });
  const { result, lines } = await t.run();
  expect(result).toMatchObject({ ok: true, service: "none", errors: {} });
  expect(t.calls).toEqual(["installSetup"]);
  expect(t.said).toEqual([]);
  expect(lines.at(-1)).toBe("It does not start by itself after a restart: run it again without sudo.");
});

unix.test("a running update is waited for, said once, before anything changes", async () => {
  let held = 2;
  const t = world();
  t.deps.updateHeld = async () => {
    expect(t.calls).toEqual([]);
    return held-- > 0;
  };
  expect((await t.run()).result.ok).toBe(true);
  expect(held).toBe(-1);
  expect(t.said).toEqual(["An update is running; waiting for it to finish"]);
  expect(t.calls).toContain("installSetup");
});

unix.test("an update that never ends stops the run with nothing changed", async () => {
  const t = world({}, { updateHeld: async () => true });
  const err = await t.run().catch((e: unknown) => e);
  expect(err).toBeInstanceOf(CliError);
  expect((err as Error).message).toContain("An update is still running");
  expect((err as Error).message).toContain("Running this command again is safe.");
  expect(t.calls).toEqual([]);
});

test("the real dependency sees the update lock", async () => {
  const { updateHeld } = defaultReadyDeps(false);
  expect(await withUpdateLock(updateHeld)).toBe(true);
  expect(await updateHeld()).toBe(false);
});

/** Nothing answers until `ms` after the first question. */
function slow(ms: number, version = pkg.version) {
  let from: number | undefined;
  return async () => ((from ??= Date.now()), Date.now() - from < ms ? null : version);
}

unix.test("a running service or a started dashboard gets longer than the first wait, said once", async () => {
  for (const noService of [false, true]) {
    const t = world({}, { maxWaitMs: 5_000 });
    // The first question comes before anything is started, the second decides whether to start.
    t.deps.probe = slow(80);
    if (noService) {
      t.deps.startAlone = async () => void (t.w.hand = { version: pkg.version, shells: 0 });
    }
    const { result } = await t.run({ noService });
    expect(result).toMatchObject({ ok: true, errors: {} });
    expect(t.said).toEqual([STILL]);
    t.w.running = false;
    t.w.hand = undefined;
  }
});

unix.test("with no service running and no started process the wait ends at the first limit", async () => {
  const t = world({ silent: true }, { maxWaitMs: 60_000 });
  const { result } = await t.run({ noService: true });
  expect(result.errors.dashboard).toContain("does not answer");
  expect(t.said).toEqual([]);
}, 5_000);

/**
 * The guard runs in the real script. It accepts only a home under /home (a container's); `/home/..` in front of a real
 * folder is such a path where the system resolves it. Past the guard it stops at the unset release address.
 */
posixOnly("a POSIX shell").test("the Linux smoke test leaves a real Claude Code alone", async () => {
  const home = `/home/..${realpathSync(ctx.home)}`;
  if (!existsSync(home)) return; // `/home/..` leads elsewhere here
  const claude = join(ctx.home, ".local", "bin", "claude");
  mkdirSync(join(ctx.home, ".local", "bin"), { recursive: true });
  const smoke = async (content: string) => {
    writeFileSync(claude, content);
    const p = Bun.spawn(["sh", join(import.meta.dir, "..", "scripts", "ci.linux.smoke.sh"), "--as-user"], { env: { HOME: home, PATH: process.env.PATH }, stdout: "pipe", stderr: "pipe" });
    const [err] = await Promise.all([new Response(p.stderr).text(), p.exited]);
    return { code: p.exitCode, err };
  };
  const real = await smoke("#!/bin/sh\necho real\n");
  expect(real.code).toBe(1);
  expect(real.err).toContain("is not this test's fake; nothing was changed");
  expect(readFileSync(claude, "utf8")).toBe("#!/bin/sh\necho real\n");
  const fake = await smoke('#!/bin/sh\necho "2.1.0 (Claude Code)"\n');
  expect(fake.err).not.toContain("is not this test's fake");
  expect(fake.err).toContain("BASE");
});
