import { afterEach, describe, expect, test } from "bun:test";
import { CliError } from "../src/cli.error.ts";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import { buildHandlers, Subscribers } from "../src/host/host.dispatch.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import type { HostState, ManagerRecord } from "../src/host/host.types.ts";
import { TITLE_RANK } from "../src/server/chat.title.ts";
import { one, projectIn, regs, setup, T0 } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// The chat title on the host record: saved by the `title` verb, kept across a reload, a resume and a fork (fake claude).
const home = useTempHome();
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});

// test-only: a suspended record (no child until resumed) with a title the dashboard resolved
const SID = "7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const rec = (cwd: string, over: Partial<ManagerRecord> = {}) => ({
  id: SID, cwd, projectKey: "-p", brainKey: "-p", agent: "manager", mode: "chat", pinned: false, transcriptPath: null, createdAt: new Date(T0).toISOString(),
  lastEventAt: null, pid: null, exit: null, restarts: [], status: "suspended", title: "Invoice export bug", titleRank: TITLE_RANK.sessionName, ...over,
}) as ManagerRecord;
const stateOf = (...managers: ManagerRecord[]): HostState => ({ version: 1, managers, pins: {} });

describe("host chat titles", () => {
  test("setTitle saves only a better title, pushes the record, and the title survives a reload", () => {
    let saved: HostState | undefined;
    const s = setup({ state: stateOf(rec(projectIn(home.home))), save: (st) => void (saved = structuredClone(st)) });
    expect(s.reg.setTitle(SID, { title: "fix the invoice", rank: TITLE_RANK.prompt }, "dashboard").title).toBe("Invoice export bug");
    expect(s.events).toEqual([]);
    expect(s.reg.setTitle(SID, { title: "Invoice export", rank: TITLE_RANK.sessionName }, "dashboard").title).toBe("Invoice export");
    expect(s.events.at(-1)).toMatchObject({ type: "status", managerId: SID, manager: { title: "Invoice export" } });
    expect(one(setup({ state: saved }).reg, SID).title).toBe("Invoice export");
    expect(() => s.reg.setTitle("nope", { title: "x", rank: TITLE_RANK.prompt }, "dashboard")).toThrow(CliError);
  });

  test("the title verb through dispatch: checked, logged with the caller (never the text), and a dropped prompt title leaves the saved state", async () => {
    const lines: string[] = [];
    let saved: HostState | undefined;
    const reg = new ManagerRegistry({
      claudeBin: ["false"], approvals: new Approvals({ timeoutMin: 0, audit: () => null }), env: {}, onEvent: () => undefined, settings: MANAGERS_DEFAULTS, loadSnapshot: () => null,
      save: (st) => void (saved = structuredClone(st)), log: (l) => void lines.push(l),
      state: stateOf(rec(projectIn(home.home), { title: "secret customer payroll", titleRank: TITLE_RANK.prompt })),
    });
    regs.push(reg);
    const verbs = buildHandlers({ registry: reg, approvals: new Approvals({ timeoutMin: 0 }), subscribers: new Subscribers(), restore: () => "noop", health: () => [], crashNote: () => null, agents: async () => [] });
    const title = (args: Record<string, unknown>) => Promise.resolve().then(() => verbs.title!(args as never, {} as never)) as Promise<ManagerRecord>;
    await expect(title({ managerId: SID, title: "", rank: 4 })).rejects.toThrow("title: use 1-200 characters");
    // a plain lower-ranked title never replaces it; the privacy drop does
    expect((await title({ managerId: SID, title: "web · 2026-11-28", rank: 4, by: "dashboard" })).title).toBe("secret customer payroll");
    expect((await title({ managerId: SID, title: "web · 2026-11-28", rank: 4, dropPrompt: true, by: "dashboard" })).titleRank).toBe(TITLE_RANK.fallback);
    expect(JSON.stringify(saved)).not.toContain("secret");
    expect(lines).toEqual([`manager ${SID}: title set from source rank 4, prompt title dropped (by dashboard)`]);
  });

  // test-only: a first message longer than a title
  const LONG = "Please look into why the invoice export drops the last row when the customer has more than fifty open invoices";

  test("a new chat takes its first owner prompt as the title at once, cut at a word; a later prompt leaves it", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: projectIn(home.home), separate: true });
    expect(one(s.reg, m.id).title).toBeUndefined();
    await s.reg.send(m.id, "/model opus", crypto.randomUUID(), "owner");
    expect(one(s.reg, m.id).title).toBeUndefined();
    await s.reg.send(m.id, LONG, crypto.randomUUID(), "owner");
    const t = one(s.reg, m.id);
    expect(t).toMatchObject({ title: "Please look into why the invoice export drops the last row when the customer…", titleRank: TITLE_RANK.prompt });
    expect(Array.from(t.title!).length).toBeLessThanOrEqual(80);
    expect(s.events.some((e) => e.type === "status" && e.manager?.title === t.title)).toBe(true);
    await s.reg.send(m.id, "and also the totals", crypto.randomUUID(), "owner");
    expect(one(s.reg, m.id).title).toBe(t.title);
  });

  test("a start with a prompt is titled from it; a fallback title gives way, a better one stays", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: projectIn(home.home), separate: true, prompt: "fix the login form" });
    expect(one(s.reg, m.id)).toMatchObject({ title: "fix the login form", titleRank: TITLE_RANK.prompt });
    const kept = setup({ state: stateOf(rec(projectIn(home.home, "other"), { status: "waiting" })) });
    await kept.reg.send(SID, "fix the login form", crypto.randomUUID(), "owner");
    expect(one(kept.reg, SID).title).toBe("Invoice export bug");
    const fallback = setup({ state: stateOf(rec(projectIn(home.home, "third"), { title: "third · Nov 28", titleRank: TITLE_RANK.fallback })) });
    await fallback.reg.send(SID, "fix the login form", crypto.randomUUID(), "owner");
    expect(one(fallback.reg, SID)).toMatchObject({ title: "fix the login form", titleRank: TITLE_RANK.prompt });
  });

  test("with Keep prompt text off a prompt never becomes the title", async () => {
    const s = setup({ keepPromptText: () => false });
    const m = await s.reg.start({ cwd: projectIn(home.home), separate: true, prompt: "secret customer payroll" });
    await s.reg.send(m.id, "more payroll", crypto.randomUUID(), "owner");
    expect(one(s.reg, m.id).title).toBeUndefined();
  });

  test("a resume keeps the title", async () => {
    const s = setup({ state: stateOf(rec(projectIn(home.home))) });
    const m = await s.reg.resume(SID);
    expect(m.pid).toBeNumber();
    expect(one(s.reg, SID)).toMatchObject({ title: "Invoice export bug", titleRank: TITLE_RANK.sessionName });
  });

  test("a fork keeps its parent's title; renaming the parent later leaves the fork's alone", async () => {
    const cwd = projectIn(home.home);
    const s = setup({ state: stateOf(rec(cwd)) });
    const fork = await s.reg.adopt({ sessionId: SID, cwd, mode: "fork" });
    expect(fork.id).not.toBe(SID);
    expect(fork).toMatchObject({ forkedFrom: SID, title: "Invoice export bug", titleRank: TITLE_RANK.sessionName });
    await s.reg.rename(SID, "Billing", "loopback");
    expect(one(s.reg, SID)).toMatchObject({ name: "Billing", title: "Billing", titleRank: TITLE_RANK.rename });
    expect(one(s.reg, fork.id).title).toBe("Invoice export bug");
  });
});
