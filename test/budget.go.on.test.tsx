// S10: a chat the spending limit cut in the middle of his request goes on by itself once the limit lets go. It starts a paid turn, so each
// condition has a test; then the whole way runs on the real registry, budget and crash resumer against a stand-in Claude.
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { evaluateBudget } from "../src/budget/budget.eval.ts";
import { nextBudgetOverride, smartDefaults, smartSettings, type GoOnSettings } from "../src/config/config.smart.ts";
import { GO_ON_MAX_MS, goesOn, goOnAfterPause, requestOpen, type GoOnFacts } from "../src/host/budget.go.on.ts";
import { CrashResumer } from "../src/host/crash.resume.ts";
import { HostBudget } from "../src/host/host.budget.ts";
import type { BudgetState, ManagerRecord } from "../src/host/host.types.ts";
import { newRecord } from "../src/host/manager.spawn.ts";
import { capture, fileRows } from "../src/tasks/tasks.inbox.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { GoOnAfterPause } from "../src/web/components/budget.go.on.tsx";
import { wentOnLine } from "../src/web/lib/budget.stop.ts";
import { one, projectIn, regs, setup } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

afterEach(async () => { await Promise.all(regs.splice(0).map((r) => r.stopAll())); });
const home = useTempHome();

const CUT = new Date(2026, 11, 14, 22, 0); // test-only: local clock
const at = (h: number, day = 14) => new Date(2026, 11, day, h, 0);
type Exit = NonNullable<ManagerRecord["exit"]>;
const cutChat = (over: Partial<ManagerRecord> = {}, exit: Partial<Exit> = {}): ManagerRecord => ({
  ...newRecord({ id: "m1", cwd: "/w", agent: "manager" }, CUT), status: "suspended", pid: null, note: "[claude-manager] go on",
  exit: { code: 0, signal: null, at: CUT.toISOString(), reason: "budget", problem: "interrupted", cut: { by: "budget" }, lifted: true, ...exit }, ...over,
});
const ON: GoOnSettings = { afterAdd: true, newDay: true };
const facts = (over: Partial<GoOnFacts> = {}): GoOnFacts => ({ now: at(23), pressedAt: at(23).toISOString(), settings: ON, open: true, ...over });
const midnight = { now: at(0, 15), pressedAt: undefined };

describe("when a cut chat goes on by itself", () => {
  test("after his own press, and at midnight", () => {
    expect(goesOn(cutChat(), facts())).toBe("added");
    expect(goesOn(cutChat(), facts(midnight))).toBe("new-day");
  });
  test("each switch rules its own case; by default only his press counts", () => {
    expect(smartDefaults().goOn).toEqual({ afterAdd: true, newDay: false });
    expect(goesOn(cutChat(), facts({ settings: { afterAdd: false, newDay: true } }))).toBeNull();
    expect(goesOn(cutChat(), facts({ ...midnight, settings: smartDefaults().goOn }))).toBeNull();
    expect(goesOn(cutChat(), facts({ settings: smartDefaults().goOn }))).toBe("added");
  });
  test("a press before the cut, or a limit he raised or switched off, is not that press", () => {
    expect(goesOn(cutChat(), facts({ pressedAt: at(21).toISOString() }))).toBeNull();
    expect(goesOn(cutChat(), facts({ pressedAt: undefined }))).toBeNull();
  });
  test("only while the request is open", () => expect(goesOn(cutChat(), facts({ open: false }))).toBeNull());
  test("only once per cut", () => expect(goesOn(cutChat({}, { wentOn: true }), facts())).toBeNull());
  test("not when he stopped it", () => {
    expect(goesOn(cutChat({}, { reason: "owner" }), facts())).toBeNull();
    expect(goesOn(cutChat({}, { cut: { by: "owner" } }), facts())).toBeNull();
    expect(goesOn(cutChat({ ownerStopHeld: true }), facts())).toBeNull();
  });
  test("not when it had finished, or its work went to another chat", () => {
    expect(goesOn(cutChat({}, { problem: undefined }), facts())).toBeNull();
    expect(goesOn(cutChat({ continuedIn: "m2" }), facts())).toBeNull();
  });
  test("only within 12 hours", () => {
    const late = (ms: number) => { const now = new Date(CUT.getTime() + ms); return facts({ now, pressedAt: now.toISOString() }); };
    expect(goesOn(cutChat(), late(GO_ON_MAX_MS))).toBe("added");
    expect(goesOn(cutChat(), late(GO_ON_MAX_MS + 1))).toBeNull();
  });
  test("not while it runs, in a terminal, or for a job's own session", () => {
    expect(goesOn(cutChat({ status: "working", pid: 4 }), facts())).toBeNull();
    expect(goesOn(cutChat({ mode: "terminal" }), facts())).toBeNull();
    expect(goesOn(cutChat({ unattended: true }), facts())).toBeNull();
  });
});

test("only the owner's own press is marked; it reaches the host today and is gone tomorrow", () => {
  const zero = { date: "", extraUsd: 0 };
  expect(nextBudgetOverride(zero, CUT).pressedAt).toBeUndefined(); // a command, or an agent
  const his = nextBudgetOverride(zero, CUT, true);
  expect(nextBudgetOverride(his, at(23))).toEqual({ date: "2026-12-14", extraUsd: 10, pressedAt: CUT.toISOString() });
  const stateAt = (now: Date) => evaluateBudget({ totalToday: 1, totalWeek: 1, perManager: {} }, smartSettings({ smart: { budgetOverride: his } } as never, now).settings, now);
  expect(stateAt(at(23)).pressedAt).toBe(CUT.toISOString());
  expect(stateAt(at(1, 15)).pressedAt).toBeUndefined();
  expect(smartSettings({ smart: { goOn: { newDay: "yes" } } } as never).warnings[0]).toContain("smart.goOn.newDay");
});

describe("on the real registry", () => {
  const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`; // test-only
  async function cut(o: { settings?: GoOnSettings; file?: "done" | "none" } = {}) {
    const s = setup({ bin: join(import.meta.dir, "fixtures", "fake-claude-queue.ts") });
    const log = join(home.home, `${crypto.randomUUID()}.log`);
    writeFileSync(log, "");
    Object.assign(s.env, { FAKE_LOG: log, CLAUDE_MANAGER_TEST_PID: String(process.pid) });
    const db = openTasksDb(join(home.home, `${crypto.randomUUID()}.db`));
    let budget: HostBudget;
    const paused = (id: string) => budget.paused(id);
    const now = () => new Date(s.clock.t);
    s.clock.t = CUT.getTime();
    new CrashResumer({ registry: s.reg, settings: { crashMaxResumes: 3, crashWindowMin: 10 }, pushHealth: () => undefined, notify: () => undefined, log: () => undefined, paused, unattended: () => false, report: () => false, now: () => s.clock.t });
    const logs: string[] = [];
    const goOn = goOnAfterPause({ reg: s.reg, db: () => db, settings: () => o.settings ?? smartDefaults().goOn, paused, log: (l) => void logs.push(l), now });
    budget = new HostBudget({ reg: s.reg, log: () => undefined, onEvent: () => undefined, writeModState: () => undefined, modBase: () => ({ routing: "auto", planGuard: true, tiers: { basic: "b", work: "w", think: "t" } }), now, onLift: (r, p) => void goOn(r, p) });
    const m = await s.reg.start({ cwd: projectIn(home.home) });
    await s.reg.send(m.id, "HOLD please build the page today", u(1), "owner", [], "owner", { ownerTry: true });
    if (o.file !== "none") capture(db, { managerId: m.id, project: "p", cwd: "/p", uuid: u(1), text: "please build the page today", channel: "web" }, 1);
    const read = () => readFileSync(log, "utf8").split("\n").filter((l) => l.startsWith("user "));
    await s.until(() => s.evs().find((e) => e.type === "user"), "the turn");
    const push = (level: BudgetState["level"], spent: number, over: Partial<BudgetState> = {}) => budget.apply({ level, spentTodayUsd: spent, limitTodayUsd: 20, perManager: {}, at: now().toISOString(), ...over });
    push("runaway", 31);
    await s.until(() => (one(s.reg, m.id).exit?.problem === "interrupted" ? true : undefined), "the cut");
    if (o.file === "done") {
      const { task } = fileRows({ db, now: () => 2 }, { ids: [1], action: "task", title: "Build the page", by: "manager:x" });
      db.run("UPDATE tasks SET status = 'done' WHERE id = ?", [task!.id]);
    }
    const press = () => { s.clock.t += 60_000; push("ok", 31, { limitTodayUsd: 35, pressedAt: now().toISOString() }); };
    return { ...s, id: m.id, read, push, press, budget, logs, db };
  }

  test("his +$5: it goes on once, as a note of the app, and says when", async () => {
    const s = await cut();
    s.press();
    await s.until(() => (s.read().length === 2 ? true : undefined), "the turn that goes on");
    expect(s.read()[1]).toStartWith("user [claude-manager] No person rejected this.");
    await s.until(() => (one(s.reg, s.id).wentOnAt ? true : undefined), "the time");
    expect(wentOnLine(one(s.reg, s.id).wentOnAt)).toBe("Went on at 22:01, after the spending limit.");
    s.press();
    s.budget.refresh();
    await Bun.sleep(100);
    expect(s.read()).toHaveLength(2);
    await s.reg.send(s.id, "I am back", u(2), "owner", [], "owner", { ownerTry: true });
    expect(one(s.reg, s.id).wentOnAt).toBeUndefined();
  });

  test("midnight: nothing by default, on with his switch", async () => {
    for (const newDay of [false, true]) {
      const s = await cut({ settings: { afterAdd: true, newDay } });
      s.clock.t = at(0, 15).getTime();
      s.budget.refresh();
      await Bun.sleep(newDay ? 0 : 150);
      if (newDay) await s.until(() => (s.read().length === 2 ? true : undefined), "the turn that goes on");
      expect(s.read()).toHaveLength(newDay ? 2 : 1);
      expect(one(s.reg, s.id).exit?.lifted).toBe(newDay ? undefined : true); // else it keeps its Go on button
    }
  });

  test("a finished request, one that never was a request, and a chat he stopped stay as they are", async () => {
    for (const file of ["done", "none"] as const) {
      const s = await cut({ file });
      expect(requestOpen(s.db, s.id)).toBe(false);
      s.press();
      await Bun.sleep(150);
      expect(s.read()).toHaveLength(1);
    }
    const s = await cut();
    await s.reg.stop(s.id, "owner");
    s.press();
    await Bun.sleep(150);
    expect(s.read()).toHaveLength(1);
  });

  test("a try that fails is not made again: the chat keeps its button", async () => {
    const s = await cut();
    s.children.length = 0;
    const real = s.reg.sendNote.bind(s.reg);
    let tries = 0;
    s.reg.sendNote = async () => { tries++; throw new Error("no room"); };
    s.press();
    await s.until(() => (s.logs.some((l) => l.includes("no room")) ? true : undefined), "the failure in the log");
    s.push("runaway", 60);
    s.press();
    await Bun.sleep(80);
    s.reg.sendNote = real;
    expect(tries).toBe(1);
    expect(one(s.reg, s.id).exit).toMatchObject({ reason: "budget", problem: "interrupted", lifted: true, wentOn: true });
  });
});

test("the two switches stand beside the budget and save one key each", () => {
  const html = renderToStaticMarkup(createElement(GoOnAfterPause, { goOn: smartDefaults().goOn, readOnly: false, busy: false, onSave: async () => true }));
  expect(html).toContain("Go on by itself after a pause");
  expect(html.match(/role="switch"/g)).toHaveLength(2);
  expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
});
