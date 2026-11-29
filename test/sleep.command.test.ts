import { describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { commands } from "../src/commands/commands.registry.ts";
import { sleepCommand } from "../src/commands/sleep.command.ts";
import { configPath, loadConfig } from "../src/config/config.store.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import { applyPreset, setEscalate } from "../src/policy/policy.service.ts";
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

/** Install + apply `preset` at user scope. */
async function enforced(preset: "balanced" | "strict" | "autonomous" = "balanced") {
  await install(resolveTarget("user"), await loadConfig());
  await applyPolicy((c) => applyPreset(c, preset, "user"));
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

describe("sleep command", () => {
  test("is registered", () => {
    expect(commands.map((c) => c.name)).toContain("sleep");
  });

  test("on --yes writes the footprint and status says asleep", async () => {
    await enforced();
    const dir = repo();
    const { out } = await run(...sleepOnArgs(dir));
    expect(out).toContain("owner-only actions (push, publish, deploy, rm -r) are queued, never run, unless that row's push is allow");
    expect(out).toContain("denies prompts instead of waiting (permissions.denyInsteadOfPrompting)");
    expect(out).toContain("Sleep never loosens a main-session rule you set yourself (your deny/ask overrides stay).");
    expect(out).toContain("The manager may edit and commit in this project; an edited build script, test or git hook could run commands indirectly — review the night's commits when you wake.");
    expect(out).toContain("up to 10 extra turns per manager session");
    expect(out).toContain(`project: ${dir}`);
    expect(out).toMatch(/until \d\d:\d\d \(2\.0 h from now\)/);
    expect(out).toContain("denyInsteadOfPrompting");
    expect(settings()).toContain('"denyInsteadOfPrompting": true');
    expect(settings()).toContain('"Stop"');
    const status = (await run("status")).out;
    expect(status).toMatch(/^asleep until \d\d:\d\d \(\d+h \d+m left\)/);
    expect(status).toContain(`project: ${dir}`);
  });

  test("on without --yes on a non-TTY asks for --yes and writes nothing", async () => {
    await enforced();
    const before = settings();
    expect(await fail("on", "--project", repo(), "--dev-hook")).toContain("--yes");
    expect(settings()).toBe(before);
    expect((await loadConfig()).policy!.sleep).toBeUndefined();
  });

  test("a --project outside a git repo fails before the prompt and writes nothing", async () => {
    await enforced();
    const before = settings();
    const plain = join(ctx.home, "plain");
    mkdirSync(plain, { recursive: true });
    const msg = await fail("on", "--project", plain, "--dev-hook"); // no --yes: the non-TTY error would come second
    expect(msg).toContain("not inside a git repository");
    expect(msg).not.toContain("--yes");
    expect(settings()).toBe(before);
  });

  test("invalid --until exits 1 with the message and writes nothing", async () => {
    await enforced();
    const before = settings();
    expect(await fail(...sleepOnArgs(repo(), "tomorrow-ish"))).toContain('bad time "tomorrow-ish"');
    expect(await fail(...sleepOnArgs(repo(), isoIn(30)))).toContain("until");
    expect(await fail("on", "--max-continues", "x", "--project", repo(), "--yes")).toContain("--max-continues");
    expect(settings()).toBe(before);
  });

  test("the Autonomous preset starts sleep as is (no preset change, no --fix needed)", async () => {
    await enforced("autonomous");
    const { code } = await run(...sleepOnArgs(repo()));
    expect(code).toBe(0);
    expect((await loadConfig()).policy).toMatchObject({ preset: "autonomous", sleep: { maxContinues: 10 } });
    expect(settings()).toContain('"denyInsteadOfPrompting": true');
  });

  test("escalation off: plain on is a 409 that suggests --fix; on --fix prints the change and off restores it", async () => {
    await enforced();
    await applyPolicy((c) => setEscalate(c, false));
    const before = settings();
    expect(await fail(...sleepOnArgs(repo()))).toContain('"claude-manager sleep on --fix"');
    expect(settings()).toBe(before);

    const { out } = await run(...sleepOnArgs(repo()), "--fix");
    expect(out).toContain("--fix changes, undone on wake:\n  * Turn on worker escalation");
    expect((await loadConfig()).policy).toMatchObject({ escalate: true, sleep: { restore: { escalate: false } } });
    await run("off");
    expect((await loadConfig()).policy!.escalate).toBe(false);
    expect((await loadConfig()).policy!.lastSleep!.restore).toBeUndefined();
    expect(settings()).toBe(before);
  });

  test("off restores the settings byte-identical, and a second off says not asleep", async () => {
    await enforced();
    const before = settings();
    await run(...sleepOnArgs(repo()));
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
    expect(json).toMatchObject({ state: "asleep", projectDir: dir, maxContinues: 10, sessions: 0 });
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
