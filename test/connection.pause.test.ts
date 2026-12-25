import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderConnections } from "../src/commands/connections.command.ts";
import { loadList, parseListText, writeList } from "../src/claude/connection.store.ts";
import { listFromInput } from "../src/claude/connections.input.ts";
import { pickConnection, tryOrder } from "../src/claude/connections.pick.ts";
import { viewOfLoaded } from "../src/claude/connections.view.ts";
import { ownerPick } from "../src/claude/connections.use.ts";
import type { ConnList, ConnStateFile } from "../src/claude/connections.types.ts";
import { ConnectionRecheck } from "../src/host/connection.recheck.ts";
import { useConnection } from "../src/host/connection.wiring.ts";
import { inputsOf, onlyActive, stateChip } from "../src/web/lib/claude.connection.ts";
import { memPort, tokenEntry } from "./connection.port.fixture.ts";
import { scene, T0 } from "./connection.scene.fixture.ts";

const NOW = new Date("2026-12-10T10:00:00.000Z");
const EMPTY: ConnStateFile = { version: 1, entries: {} };
const list = (extra: Partial<ConnList> = {}): ConnList => ({
  version: 2, mode: "auto", setAt: "x", source: "ui",
  entries: [tokenEntry("a", "token-value-aa", { paused: true }), tokenEntry("b", "token-value-bb")], ...extra,
});

let dir: string;
let before: string | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cm-pause-"));
  before = process.env.CLAUDE_MANAGER_HOME;
  process.env.CLAUDE_MANAGER_HOME = dir;
});
afterEach(() => {
  if (before === undefined) delete process.env.CLAUDE_MANAGER_HOME;
  else process.env.CLAUDE_MANAGER_HOME = before;
  rmSync(dir, { recursive: true, force: true });
});

test("a paused entry is never picked: auto, preferred, sticky current, last resort and wait time", () => {
  expect(tryOrder(list()).map((e) => e.id)).toEqual(["b"]);
  expect(tryOrder(list({ mode: "manual", preferred: "a" })).map((e) => e.id)).toEqual(["b"]);
  expect(pickConnection(list(), { ...EMPTY, current: "a" }, NOW)).toMatchObject({ entry: { id: "b" }, failedOver: false });
  const until = "2026-12-10T12:00:00.000Z";
  const l = list();
  const fpB = pickConnection(l, EMPTY, NOW).entry!;
  const port = memPort(l.entries);
  port.mark(fpB, { kind: "rate_limit", resetsAt: until }, NOW);
  expect(port.pick(NOW, { tryExhausted: true }).entry?.id).toBe("b");
  expect(pickConnection({ ...l, entries: [l.entries[0]!] }, EMPTY, NOW, { tryExhausted: true })).toMatchObject({ entry: null, waitUntil: null });
});

test("the flag is stored, kept by a save that doesn't name it, and the last active entry is refused", () => {
  const saved = list();
  saved.entries = saved.entries.map((e) => ({ ...e, baseUrl: "https://proxy.invalid" }));
  expect(parseListText(JSON.stringify(saved), "list", "x").entries.map((e) => e.paused)).toEqual([true, undefined]);
  const body = { mode: "auto", entries: saved.entries.map((e) => ({ id: e.id, name: e.name, kind: e.kind, baseUrl: e.baseUrl })) };
  expect(listFromInput(body, saved, NOW).entries.map((e) => e.paused)).toEqual([true, undefined]);
  const replaced = { ...body, entries: [{ ...body.entries[0]!, token: "token-value-new" }, body.entries[1]!] };
  expect(listFromInput(replaced, saved, NOW).entries[0]!.paused).toBe(true);
  const pauseLast = { ...body, entries: [body.entries[0]!, { ...body.entries[1]!, paused: true }] };
  expect(() => listFromInput(pauseLast, saved, NOW)).toThrow("at least one connection must stay active");
  expect(() => listFromInput({ ...body, entries: [body.entries[0]!] }, saved, NOW)).toThrow("at least one connection must stay active");
});

test("Switch now resumes a paused entry, on the host and without it", async () => {
  writeList(list(), "none");
  ownerPick("a", NOW);
  expect(loadList().list.entries[0]!.paused).toBeUndefined();

  const port = memPort(list().entries);
  const reg = { list: () => [], connStale: () => false, applyConnections: async () => ({ restarted: 0, pending: 0 }) };
  const { event } = await useConnection(port, reg, "a", { notify: () => {}, log: () => {}, now: NOW, announce: () => {} });
  expect(port.entries[0]!.paused).toBeUndefined();
  expect(event.kind).toBe("back-to-primary");
});

test("the automatic recheck spends no call on a paused entry", async () => {
  const port = memPort(list().entries);
  port.mark(port.entries[0]!, { kind: "rejected" }, NOW);
  const probed: string[] = [];
  const recheck = new ConnectionRecheck({ port, probe: async (e) => (probed.push(e.id), { ok: true, errorClass: null, message: "ok", fp: null, latencyMs: 1 }), onOk: () => {}, log: () => {} });
  await recheck.tick();
  await recheck.ownerChanged();
  expect(probed).not.toContain("a");
  recheck.dispose();
});

test("pausing the connection in use with no other usable one: chats stop, wait and resume by themselves", async () => {
  const port = memPort([tokenEntry("a", "token-value-aa"), tokenEntry("b", "token-value-bb")]);
  port.mark(port.entries[1]!, { kind: "rate_limit", resetsAt: new Date(T0 + 3_600_000).toISOString() }, new Date(T0));
  const s = scene(port, 1);
  port.entries = [{ ...port.entries[0]!, paused: true }, port.entries[1]!];
  s.f.paused();
  await s.flush();
  expect(s.calls).toEqual(["stop-quiet m0 connection"]);
  expect(s.f.waiting).toBe(1);

  port.entries = [tokenEntry("a", "token-value-aa"), port.entries[1]!];
  s.f.release(true);
  await s.advance(10_000);
  await s.finishAll();
  expect(s.calls).toContain("resend m0"); // its last turn never reached Claude Code
  expect(s.f.waiting).toBe(0);
  s.f.dispose();
});

test("with another usable connection the pause leaves the move to the hot swap", async () => {
  const port = memPort([tokenEntry("a", "token-value-aa", { paused: true }), tokenEntry("b", "token-value-bb")]);
  const s = scene(port, 1);
  s.f.paused();
  await s.flush();
  expect(s.calls).toEqual([]);
  s.f.dispose();
});

test("CLI list and row chip say paused, and the view and PUT body keep the entry", () => {
  writeList(list(), "none");
  const view = viewOfLoaded(loadList(), null, null, NOW, { caps: { version: 1, caps: {} } });
  expect(view.active).toBe("b");
  expect(renderConnections(view)).toMatch(/1\. A .*paused/);
  expect(stateChip(view.entries[0]!, false)).toEqual({ tone: "neutral", text: "Paused" });
  expect(onlyActive(view.entries, "b")).toBe(true);
  expect(onlyActive(view.entries, "a")).toBe(false);
  expect(inputsOf(view)[0]).not.toHaveProperty("paused");
});
