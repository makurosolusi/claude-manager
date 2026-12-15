import { afterEach, describe, expect, test } from "bun:test";
import { CliError } from "../src/cli.error.ts";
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
    expect(s.reg.setTitle(SID, { title: "fix the invoice", rank: TITLE_RANK.prompt }).title).toBe("Invoice export bug");
    expect(s.events).toEqual([]);
    expect(s.reg.setTitle(SID, { title: "Invoice export", rank: TITLE_RANK.sessionName }).title).toBe("Invoice export");
    expect(s.events.at(-1)).toMatchObject({ type: "status", managerId: SID, manager: { title: "Invoice export" } });
    expect(one(setup({ state: saved }).reg, SID).title).toBe("Invoice export");
    expect(() => s.reg.setTitle("nope", { title: "x", rank: TITLE_RANK.prompt })).toThrow(CliError);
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
