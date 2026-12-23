import { afterEach, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../src/config/config.store.ts";
import { Approvals } from "../src/host/approvals.ts";
import { managerAnswer } from "../src/host/approvals.manager.ts";
import { fileStamp } from "../src/host/approvals.wait.ts";
import type { ChatProcess } from "../src/host/chat.process.ts";
import type { PermissionRequest } from "../src/host/chat.permission.ts";
import { childPaths } from "../src/host/chat.stdio.ts";
import type { HandoffFile } from "../src/host/host.handoff.types.ts";
import type { HostState, ManagerRecord } from "../src/host/host.types.ts";
import { checkpointPath } from "../src/host/manager.checkpoint.ts";
import { resetFsSafe } from "../src/host/fs.safe.ts";
import { bridgePermission, sleepCards, tendCards } from "../src/host/manager.permission.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { PolicySnapshot } from "../src/policy/policy.types.ts";
import { t } from "../src/telegram/telegram.lang.ts";
import { settledText } from "../src/web/components/approval.parts.tsx";
import { one, projectIn, regs, setup, type Opts } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// A helper's ordinary file edit waits 8 h for the owner; everything else keeps 60 min. The clock and timers are fake.

const home = useTempHome();
const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = new Date("2026-12-23T08:00:00Z");
const at = (ms: number) => new Date(NOW.getTime() + ms);
/** Timer delays in whole minutes: a timer armed after the check is a few ms shorter. */
const minutes = (delays: number[]) => delays.map((ms) => Math.round(ms / MIN));
const setConfig = (c: unknown) => { mkdirSync(home.app, { recursive: true }); writeFileSync(join(home.app, "config.json"), JSON.stringify(c)); };
const asleep = (cwd: string, from = NOW.getTime()): PolicySnapshot => ({
  version: 3, compiledBy: "test", configSha: "test", protect: "ask", matrix: {}, testCommands: [], delegate: { caps: [], maxTtlMin: 0 },
  sleep: { since: new Date(from).toISOString(), until: new Date(from + 9 * HOUR).toISOString(), projectDir: cwd, maxContinues: 5 },
});

afterEach(async () => {
  setCurrentLang("en");
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});

function project() {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "wait-"))); // test-only
  mkdirSync(join(cwd, ".git"));
  writeFileSync(join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n");
  mkdirSync(join(cwd, "src"));
  writeFileSync(join(cwd, "src", "a.ts"), "a");
  return cwd;
}

type Carried = Parameters<typeof bridgePermission>[0]["carried"];

/** A card as the host makes it, once its long-wait check is over (`checked` is that moment; `delays` are its timers, newest last). */
async function card(o: Parameters<typeof make>[0] = {}) {
  const made = make(o);
  await made.checked;
  return made;
}

function make(o: { cwd?: string; tool?: string; input?: Record<string, unknown>; agentId?: string | null; now?: Date; carried?: Carried; known?: boolean } = {}) {
  const cwd = o.cwd ?? project();
  const delays: number[] = [];
  const approvals = new Approvals({ timeoutMin: 60, setTimer: (_fn, ms) => delays.push(ms), clearTimer: () => undefined, audit: () => null });
  const req = {
    requestId: "r1", toolUseId: "tu1", toolName: o.tool ?? "Edit", input: o.input ?? { file_path: join(cwd, "src", "a.ts") }, suggestions: [],
    agentId: o.agentId === undefined ? "w1" : o.agentId,
  } as PermissionRequest;
  const checked = bridgePermission({
    rec: { id: "m1", cwd } as ManagerRecord, child: { answerPermission: () => true } as unknown as ChatProcess, req, now: o.now ?? NOW,
    changed: () => undefined, log: () => undefined, knows: () => o.known ?? true,
    d: { approvals, loadSnapshot: () => null, onEvent: () => undefined }, ...(o.carried ? { carried: o.carried } : {}),
  });
  return { cwd, approvals, delays, checked, a: approvals.pending()[0]! };
}

describe("which cards wait 8 h", () => {
  test("an ordinary edit waits past 60 min and the allow runs", async () => {
    const { approvals, delays, a } = await card();
    expect(minutes(delays)).toEqual([60, 480]);
    expect(a.expiresAt).toBe(at(8 * HOUR).toISOString());
    expect((await approvals.answerChecked(a.id, "loopback", "allow", {}, at(7 * HOUR))).status).toBe("allowed");
  });

  test("a path check that never answers leaves the host responsive and the card at 60 min", async () => {
    resetFsSafe({ timeoutMs: 300, source: "setInterval(() => {}, 1000)" });
    try {
      const r = make();
      // At once, before the check: a normal card.
      expect([r.a.status, r.a.wait, r.delays]).toEqual(["pending", undefined, [HOUR]]);
      let ticks = 0;
      const beat = setInterval(() => ticks++, 10);
      await r.checked;
      clearInterval(beat);
      expect(ticks).toBeGreaterThan(5);
      expect([r.a.status, r.a.wait, r.delays, r.a.expiresAt]).toEqual(["pending", undefined, [HOUR], at(HOUR).toISOString()]);
    } finally {
      resetFsSafe();
    }
  });

  test("an answer that comes before the check ends is just an answer", async () => {
    const r = make();
    r.approvals.answer(r.a.id, "loopback", "allow", {}, at(MIN));
    await r.checked;
    expect([r.a.status, r.a.wait, r.delays]).toEqual(["allowed", undefined, [HOUR]]);
  });

  test("a late allow that can't be checked, or that nobody checked, is a deny", async () => {
    const unchecked = await card();
    expect(unchecked.approvals.answer(unchecked.a.id, "loopback", "allow", {}, at(2 * HOUR))).toMatchObject({ status: "denied", voided: true, message: expect.stringContaining("could not be checked") });
    const hung = await card();
    resetFsSafe({ timeoutMs: 200, source: "setInterval(() => {}, 1000)" });
    try {
      expect(await hung.approvals.answerChecked(hung.a.id, "loopback", "allow", {}, at(2 * HOUR))).toMatchObject({ status: "denied", voided: true, message: expect.stringContaining("could not be checked") });
    } finally {
      resetFsSafe();
    }
  });

  test("new files, notebooks and worktree files wait too", async () => {
    const cwd = project();
    const ok = async (tool: string, input: Record<string, unknown>) => (await fileStamp(tool, input, cwd, () => undefined)) !== null;
    expect(await ok("Write", { file_path: join(cwd, "new", "deep", "b.ts") })).toBe(true);
    expect(await ok("NotebookEdit", { notebook_path: join(cwd, "n.ipynb") })).toBe(true);
    expect(await ok("Edit", { file_path: join(cwd, ".claude", "worktrees", "agent-1", "src", "a.ts") })).toBe(true);
  });

  test.each(["bun test test/a.test.ts", "bunx tsc --noEmit", "ls", "cat src/a.ts", "git status"])("Bash %p stays at 60 min", async (command) => {
    expect((await card({ tool: "Bash", input: { command } })).delays).toEqual([HOUR]);
  });

  test.each([
    "package.json", "web/package.json", "bunfig.toml", "bun.lock", "bun.lockb", "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "npm-shrinkwrap.json", "tsconfig.json", "tsconfig.build.json",
    ".github/workflows/ci.yml", ".husky/pre-commit", ".githooks/pre-push", ".mcp.json", ".vscode/tasks.json", "CLAUDE.md", "docs/AGENTS.md", "node_modules/x/index.js", "scripts/build.ts",
    ".env", ".env.example", "Makefile", "deploy.sh", ".git/hooks/pre-commit", ".claude/settings.json", ".claude/worktrees/agent-1/package.json",
  ])("%p runs code or steers agents: 60 min", async (path) => {
    const cwd = project();
    expect((await card({ cwd, input: { file_path: join(cwd, path) } })).delays).toEqual([HOUR]);
  });

  test("outside and linked paths, MCP and unknown tools, the manager's own request and an unknown helper stay at 60 min", async () => {
    const cwd = project();
    symlinkSync(tmpdir(), join(cwd, "out"));
    symlinkSync(join(tmpdir(), "nowhere-431"), join(cwd, "dangling"));
    writeFileSync(join(cwd, "package.json"), "{}");
    symlinkSync(join(cwd, "package.json"), join(cwd, "src", "pkg.ts"));
    for (const p of ["../x.ts", "/etc/hosts", "out/x.ts", "dangling", "src/pkg.ts"]) {
      expect([p, (await card({ cwd, input: { file_path: p.startsWith("/") ? p : join(cwd, p) } })).delays]).toEqual([p, [HOUR]]);
    }
    for (const tool of ["mcp__x__write", "SomethingElse"]) expect((await card({ cwd, tool })).delays).toEqual([HOUR]);
    expect((await card({ agentId: null })).delays).toEqual([HOUR]);
    expect((await card({ known: false })).delays).toEqual([HOUR]);
  });
});

describe("a late allow", () => {
  const voidedBy = async (change: (cwd: string) => void, path = "src/a.ts") => {
    const cwd = project();
    const r = await card({ cwd, input: { file_path: join(cwd, path) } });
    expect(minutes(r.delays)).toEqual([60, 480]);
    change(cwd);
    return r.approvals.answerChecked(r.a.id, "loopback", "allow", {}, at(2 * HOUR));
  };

  test("is a deny after the branch or the file changed, or a new link appeared in the path", async () => {
    expect(await voidedBy((cwd) => writeFileSync(join(cwd, ".git", "HEAD"), "ref: refs/heads/other\n"))).toMatchObject({ status: "denied", voided: true, message: expect.stringContaining("branch changed") });
    expect(await voidedBy((cwd) => writeFileSync(join(cwd, "src", "a.ts"), "changed"))).toMatchObject({ status: "denied", message: expect.stringContaining("file changed") });
    expect(await voidedBy((cwd) => writeFileSync(join(cwd, "src", "new.ts"), "x"), "src/new.ts")).toMatchObject({ status: "denied" });
    expect(await voidedBy((cwd) => (mkdirSync(join(cwd, "lib")), symlinkSync(join(cwd, "lib"), join(cwd, "src", "gen"))), "src/gen/b.ts")).toMatchObject({ status: "denied", voided: true });
  });

  test("before 60 min nothing is checked again", async () => {
    const r = await card();
    writeFileSync(join(r.cwd, "src", "a.ts"), "changed");
    expect((await r.approvals.answerChecked(r.a.id, "loopback", "allow", {}, at(59 * MIN))).status).toBe("allowed");
  });

  test("an allow past the expiry is a deny even when the timer has not fired", async () => {
    const r = await card();
    expect(r.approvals.answer(r.a.id, "loopback", "allow", {}, at(9 * HOUR))).toMatchObject({ status: "denied", by: "timeout", voided: true });
  });

  test("by a manager is refused after 60 min, not logged, and the card stays for the owner", async () => {
    const r = await card();
    const logged: unknown[] = [];
    const answer = (now: Date) => managerAnswer({ managerId: "m1", approvalId: r.a.id, decision: "allow", reason: "an ordinary edit inside the project" }, {
      approvals: r.approvals, loadConfig: () => ({ managerApprovals: true }) as unknown as Config, loadSnapshot: () => ({ ...asleep(r.cwd), sleep: undefined }),
      cwdOf: () => r.cwd, now: () => now, record: ((line: unknown) => void logged.push(line)) as never,
    });
    await expect(answer(at(61 * MIN))).rejects.toThrow("only the owner");
    expect(() => r.approvals.answer(r.a.id, "manager:m1", "allow", {}, at(61 * MIN))).toThrow("only the owner");
    expect([logged.length, r.a.status]).toEqual([0, "pending"]);
    expect((await answer(at(59 * MIN))).status).toBe("allowed");
  });

  test("tells him why in his language", () => {
    const denied = { status: "denied" as const, voided: true as const, by: "loopback" };
    expect(settledText(denied, {})).toBe("Not allowed: the project or file changed while this waited, so nothing ran");
    expect(settledText({ ...denied, by: "timeout" }, {})).toContain("already expired");
    setCurrentLang("id");
    expect(settledText(denied, {})).toStartWith("Tidak diizinkan: proyek atau berkasnya berubah");
    expect(t("id").voided(true)).toContain("sudah kedaluwarsa");
    expect(t("en").voided(false)).toContain("changed while this waited");
  });
});

describe("the helper and sleep", () => {
  test("an ended helper's card is denied; an unknown helper's keeps 60 min from its creation", async () => {
    const ended = await card();
    tendCards([ended.a], () => ({ status: "completed" }), ended.approvals, at(MIN));
    expect(ended.a).toMatchObject({ status: "denied", by: "host" });
    const unknown = await card();
    tendCards([unknown.a], () => null, unknown.approvals, at(10 * MIN));
    expect([unknown.a.status, unknown.a.expiresAt, unknown.delays.at(-1)]).toEqual(["pending", at(HOUR).toISOString(), 50 * MIN]);
    const old = await card();
    tendCards([old.a], () => null, old.approvals, at(2 * HOUR));
    expect(old.a).toMatchObject({ status: "denied", by: "timeout" });
  });

  const sleepStart = (r: ReturnType<typeof make>,o: { told?: string[]; timers?: (() => void)[] }) => sleepCards([r.a], {
    d: { approvals: r.approvals }, log: () => undefined, managerId: "m1", cwd: r.cwd, snapshot: asleep(r.cwd), now: NOW,
    notify: async (text) => void o.told?.push(text), setTimer: (fn) => o.timers?.push(fn), clearTimer: () => undefined,
  });

  test("sleep starting denies a long card at once without the manager path", async () => {
    setConfig({ managerApprovals: false });
    const r = await card();
    sleepStart(r, {});
    expect(r.a).toMatchObject({ status: "denied", by: "away", message: expect.stringContaining("Queued for the owner") });
  });

  test("with the manager path it gets the same grace window as a new card", async () => {
    setConfig({});
    const r = await card();
    const [told, timers]: [string[], (() => void)[]] = [[], []];
    sleepStart(r, { told, timers });
    expect([r.a.status, told.length, timers.length]).toEqual(["pending", 1, 1]);
    timers[0]!();
    expect(r.a).toMatchObject({ status: "denied", by: "away" });
  });
});

describe("in a running host (fake claude child)", () => {
  /** A helper starts, then asks to edit `src/a.ts`, as the CLI writes it on stdout. */
  async function asking(o: Opts) {
    let saved: HostState | null = null;
    const opts: Opts = { ...o, timeoutMin: 60, save: (s) => void (saved = structuredClone(s)) };
    const r = setup(opts);
    const cwd = projectIn(home.home, "p1");
    mkdirSync(join(cwd, "src"), { recursive: true });
    writeFileSync(join(cwd, "src", "a.ts"), "a");
    const rec = await r.reg.start({ cwd });
    const say = (line: unknown) => appendFileSync(childPaths(rec.id).out, `${JSON.stringify(line)}\n`);
    say({ type: "assistant", message: { id: "m9", role: "assistant", content: [{ type: "tool_use", id: "toolu_w1", name: "Agent", input: { run_in_background: true, description: "edit", prompt: "p" } }] } });
    say({ type: "system", subtype: "task_started", task_id: "aw1", tool_use_id: "toolu_w1", agent_id: "aw1", task_type: "local_agent", description: "edit" });
    say({ type: "control_request", request_id: "r-1", request: { subtype: "can_use_tool", tool_name: "Edit", input: { file_path: join(cwd, "src", "a.ts") }, agent_id: "aw1" } });
    const a = await r.approval();
    await r.until(() => a.wait, "the long wait"); // the card shows at once and turns long when its path is checked
    return { r, opts, rec, cwd, a, say, state: () => saved! };
  }

  test("the new card is in the checkpoint, and a handoff 7 h later keeps its id, age and file", async () => {
    const h = await asking({});
    const path = checkpointPath(h.rec.id);
    const read = () => (existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as HandoffFile) : undefined);
    const saved = await h.r.until(() => (read()?.approvalClocks?.["r-1"]?.file ? read() : undefined), "the checkpoint with the card");
    expect(saved.approvalIds).toEqual({ "r-1": h.a.id });
    expect(saved.approvalClocks!["r-1"]).toEqual({ createdAt: h.a.createdAt, branch: h.a.wait!.branch, file: h.a.wait!.file });

    regs.splice(regs.indexOf(h.r.reg), 1); // handed off: this registry must not stop the child
    expect((await h.r.reg.handoffAll()).handedOff).toEqual([h.rec.id]);
    const next = setup({ state: h.state(), timeoutMin: 60 });
    next.clock.t += 7 * HOUR;
    await next.reg.reattachAll();
    const restored = next.approvals.get(h.a.id)!;
    expect(restored).toMatchObject({ status: "pending", createdAt: h.a.createdAt, expiresAt: h.a.expiresAt, wait: h.a.wait });
    expect(Date.parse(restored.expiresAt!) - next.clock.t).toBe(HOUR);
    expect((await next.approvals.answerChecked(h.a.id, "owner", "allow", {}, new Date(next.clock.t))).status).toBe("allowed");
  }, 20_000);

  test("sleep starting reaches the pending card", async () => {
    setConfig({ managerApprovals: false });
    const h = await asking({});
    h.opts.snapshot = asleep(h.cwd, h.r.clock.t);
    h.r.reg.sleepStarted();
    expect(h.r.approvals.get(h.a.id)).toMatchObject({ status: "denied", by: "away" });
    expect(one(h.r.reg, h.rec.id).status).not.toBe("needs_you");
  }, 20_000);

  test("a helper that ends takes its card with it", async () => {
    const h = await asking({});
    h.say({ type: "system", subtype: "task_notification", task_id: "aw1", tool_use_id: "toolu_w1", status: "completed", summary: "done" });
    const done = await h.r.until(() => (h.r.approvals.get(h.a.id)!.status === "pending" ? undefined : h.r.approvals.get(h.a.id)), "the deny");
    expect(done).toMatchObject({ status: "denied", by: "host" });
  }, 20_000);
});
