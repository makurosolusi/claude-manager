import { describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { home } from "../src/app.paths.ts";
import { join } from "node:path";
import { sleepRoot } from "../src/commands/policy.command.apply.ts";
import { CliError } from "../src/cli.error.ts";
import { commands } from "../src/commands/commands.registry.ts";
import { sleepCommand } from "../src/commands/sleep.command.ts";
import { configPath, loadConfig } from "../src/config/config.store.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { appendDecision } from "../src/policy/decisions.log.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import { setProtect } from "../src/policy/policy.service.ts";
import { appendReport } from "../src/policy/sleep.store.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const HOUR = 3_600_000;
const settings = () => readFileSync(join(ctx.claude, "settings.json"), "utf8");
const isoIn = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();

/** A git root inside the temp HOME (realpath'd: macOS tmp lives under a /var symlink). */
function repo(): string {
  const dir = join(ctx.home, "repo");
  mkdirSync(join(dir, ".git"), { recursive: true });
  return realpathSync(dir);
}

/** Install + protection `mode` at user scope. */
async function enforced(mode: "off" | "ask" = "ask") {
  await install(resolveTarget("user"), await loadConfig());
  await applyPolicy((c) => setProtect(c, mode));
}

async function run(...args: string[]): Promise<{ out: string; code: number }> {
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    const code = await sleepCommand.run(args);
    return { out: log.mock.calls.map((c) => String(c[0])).join("\n"), code };
  } finally {
    log.mockRestore();
  }
}
const fail = async (...args: string[]) => {
  try {
    await run(...args);
  } catch (err) {
    expect(err).toBeInstanceOf(CliError);
    return (err as CliError).message;
  }
  throw new Error("expected a CliError");
};
const sleepOnArgs = (dir: string, until = isoIn(2)) => ["on", "--until", until, "--project", dir, "--yes", "--dev-hook"];
/** The machine-wide sleep (`--all`): writes denyInsteadOfPrompting and the sleep hooks to the user settings. */
const sleepAllArgs = (dir: string, until = isoIn(2)) => [...sleepOnArgs(dir, until), "--all"];

describe("sleep command", () => {
  test("is registered", () => {
    expect(commands.map((c) => c.name)).toContain("sleep");
  });

  test("on --all --yes writes the footprint and status says asleep", async () => {
    await enforced();
    const dir = repo();
    const { out } = await run(...sleepAllArgs(dir));
    expect(out).toContain("what would ask you (push/release, recursive delete, secret files) is denied and queued");
    expect(out).toContain("denies prompts instead of waiting (permissions.denyInsteadOfPrompting)");
    expect(out).toContain("up to 50 extra turns per manager session");
    expect(out).toContain(`project: ${dir}`);
    expect(out).toMatch(/until \d\d:\d\d \(2\.0 h from now\)/);
    expect(out).toContain("denyInsteadOfPrompting");
    expect(settings()).toContain('"denyInsteadOfPrompting": true');
    expect(settings()).toContain('"Stop"');
    const status = (await run("status")).out;
    expect(status).toMatch(/^asleep until \d\d:\d\d \(\d+h \d+m left\)/);
    expect(status).toContain(`project: ${dir}`);
  });

  test("on without --yes starts at once, with no prompt", async () => {
    await enforced();
    const { out } = await run("on", "--project", repo(), "--dev-hook");
    expect(out).toContain("Sleep mode on until");
    expect((await loadConfig()).policy!.sleep).toBeDefined();
  });

  test("a --project outside a git repo is used as is", async () => {
    await enforced();
    const plain = join(ctx.home, "plain");
    mkdirSync(plain, { recursive: true });
    const { out } = await run("on", "--project", plain, "--dev-hook");
    expect(out).toContain(`project: ${realpathSync(plain)}`);
    expect((await loadConfig()).policy!.sleep!.projectDir).toBe(realpathSync(plain));
  });

  test("a --project that does not exist is an error, not a silent fallback", async () => {
    await enforced();
    const before = settings();
    expect(await fail("on", "--project", join(ctx.home, "missing"), "--dev-hook")).toContain("does not exist");
    expect((await loadConfig()).policy!.sleep).toBeUndefined();
    expect(settings()).toBe(before);
  });

  test("sleepRoot: git root, the folder itself, home for no path outside a folder or for /", () => {
    const plain = join(ctx.home, "plain2");
    mkdirSync(plain, { recursive: true });
    expect(sleepRoot(join(repo(), ".git"))).toBe(repo());
    expect(sleepRoot(plain)).toBe(plain);
    expect(sleepRoot("/")).toBe(home());
    expect(() => sleepRoot(join(plain, "gone"))).toThrow(CliError);
    expect(sleepRoot()).toBe(process.cwd().startsWith("/") && process.cwd() !== "/" ? sleepRoot(process.cwd()) : home());
  });

  test("invalid --until exits 1 with the message and writes nothing", async () => {
    await enforced();
    const before = settings();
    expect(await fail(...sleepOnArgs(repo(), "tomorrow-ish"))).toContain('bad time "tomorrow-ish"');
    expect(await fail(...sleepOnArgs(repo(), isoIn(0.05)))).toContain("until");
    expect(await fail("on", "--max-continues", "x", "--project", repo(), "--yes")).toContain("--max-continues");
    expect(settings()).toBe(before);
  });

  test("with protection off the policy denies nothing, prompts are denied at once, and the output says so", async () => {
    await enforced("off");
    const { code, out } = await run(...sleepAllArgs(repo()));
    expect(code).toBe(0);
    expect(out).toContain("protection is off: the policy denies nothing, but a prompt that would wait for you is denied at once");
    expect(out).not.toContain("owner-only");
    expect((await loadConfig()).policy).toMatchObject({ protect: "off", sleep: { maxContinues: 50 } });
    expect(settings()).not.toContain("denyInsteadOfPrompting");
    expect(settings()).not.toContain("AskUserQuestion");
  });

  test("with --all a project-scope policy moves to user scope for the night and back on wake", async () => {
    const dir = repo();
    await install(resolveTarget("user"), await loadConfig()); // the night's user-scope settings need the user install
    await install(resolveTarget("project", dir), await loadConfig());
    await applyPolicy((c) => setProtect(c, "ask", { scope: "project", projectDir: dir }));
    const { code, out } = await run(...sleepAllArgs(dir));
    expect(code).toBe(0);
    expect(out).toContain("the policy moves to user scope for the night; wake moves it back");
    expect((await loadConfig()).policy).toMatchObject({ scope: "user", sleep: { restore: { scope: { projectDir: dir } } } });
    expect(settings()).toContain('"denyInsteadOfPrompting": true');
    await run("off");
    expect((await loadConfig()).policy).toMatchObject({ scope: "project", projectDir: dir });
    expect((await loadConfig()).policy!.lastSleep!.restore).toBeUndefined();
  });

  test("on (managers only, the default) leaves the user settings untouched and says your own sessions still ask", async () => {
    await enforced();
    const before = settings();
    const { code, out } = await run(...sleepOnArgs(repo()));
    expect(code).toBe(0);
    expect(out).toContain("your own sessions still ask you (--all covers every session)");
    expect(out).not.toContain("every Claude Code session on this machine denies prompts");
    expect((await loadConfig()).policy!.sleep!.scope).toBe("managers");
    expect(settings()).toBe(before);
    await run("off");
    expect(settings()).toBe(before);
  });

  test("off after --all restores the settings byte-identical, and a second off says not asleep", async () => {
    await enforced();
    const before = settings();
    await run(...sleepAllArgs(repo()));
    expect(settings()).not.toBe(before);
    expect((await run("off")).out).toBe("awake; prompts restored");
    expect(settings()).toBe(before);
    const again = await run("off");
    expect(again).toEqual({ out: "not asleep", code: 0 });
  });

  test("status when awake, and status --json shape", async () => {
    await enforced();
    expect((await run("status")).out).toBe("awake");
    expect(JSON.parse((await run("status", "--json")).out)).toEqual({ state: "awake" });
    const dir = repo();
    await run(...sleepOnArgs(dir));
    const json = JSON.parse((await run("status", "--json")).out);
    expect(json).toMatchObject({ state: "asleep", projectDir: dir, maxContinues: 50, sessions: 0 });
    expect(Date.parse(json.until)).toBeGreaterThan(Date.now());
    expect(Date.parse(json.since)).toBeLessThanOrEqual(Date.now());
    expect(json.remainingMinutes).toBeGreaterThan(100);
    expect(json.remainingMinutes).toBeLessThanOrEqual(120);
  });

  test("expired but not finalized says how to restore prompts; after off, the summary shows for 24 h", async () => {
    await enforced();
    await run(...sleepOnArgs(repo()));
    const stored = JSON.parse(readFileSync(configPath(), "utf8"));
    stored.policy.sleep.since = isoIn(-3); // a stored window stays valid against its own start
    stored.policy.sleep.until = isoIn(-1);
    writeFileSync(configPath(), JSON.stringify(stored));
    const expired = (await run("status")).out;
    expect(expired).toMatch(/^sleep ended at \d\d:\d\d; run claude-manager sleep off to restore prompts/);
    expect(JSON.parse((await run("status", "--json")).out).state).toBe("expired");
    await run("off");
    const ended = (await run("status")).out;
    expect(ended).toContain("awake");
    expect(ended).toContain("last sleep:");
    expect(JSON.parse((await run("status", "--json")).out)).toMatchObject({ state: "ended" });
  });

  test("report prints stored text for the current sleep, --last for the previous, and says when none", async () => {
    await enforced();
    expect((await run("report")).out).toContain("no sleep in progress");
    expect((await run("report", "--last")).out).toBe("no previous sleep recorded");
    await run(...sleepOnArgs(repo()));
    expect((await run("report")).out).toContain("no stored report");
    const since = (await loadConfig()).policy!.sleep!.since;
    const decision = { project: "/work/a", worker: "coder", decision: "declined", reason: "not in the brief at all", riskCheck: { reversible: true, outsideProject: false, touchesSecrets: false, risk: "low" } };
    appendDecision(decision, new Date(Date.parse(since) - 1000)); // before the sleep: not counted
    appendDecision(decision);
    appendDecision(decision);
    expect((await run("report")).out).toContain("2 manager decisions while you slept");
    appendReport(since, "sess-1", "Sleep report\nQueued: git push origin main");
    appendReport(since, "sess-2", "other session");
    const all = (await run("report")).out;
    expect(all).toContain("=== session sess-1");
    expect(all).toContain("Queued: git push origin main");
    expect(all).toContain("other session");
    const one = (await run("report", "--session", "sess-2")).out;
    expect(one).toContain("other session");
    expect(one).not.toContain("Queued:");
    expect(await fail("report", "--session", "../etc")).toContain("invalid --session");
    expect((await run("report", "--last")).out).toBe("no previous sleep recorded");
    await run("off");
    expect((await run("report")).out).toContain("no sleep in progress");
    expect((await run("report", "--last")).out).toContain("Queued: git push origin main");
  });

  test("bad subcommand is a usage error", async () => {
    expect(await fail("nap")).toContain('unknown sleep subcommand "nap"');
    expect(await fail()).toContain("Usage: claude-manager sleep");
  });
});
