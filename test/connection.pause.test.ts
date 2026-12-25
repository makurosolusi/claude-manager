import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderConnections } from "../src/commands/connections.command.ts";
import { loadList, parseListText, writeList } from "../src/claude/connection.store.ts";
import { listFromInput } from "../src/claude/connections.input.ts";
import { expiryWarnings, pickConnection, tryOrder } from "../src/claude/connections.pick.ts";
import { refreshCaps } from "../src/host/connection.caps.probe.ts";
import { modelsTick } from "../src/host/connection.models.watch.ts";
import { expiryTick } from "../src/host/connection.wiring.ts";
import { refreshCatalog } from "../src/models/models.refresh.ts";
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

test("a paused entry gets no vision check, no model watch, no catalog fetch and no expiry reminder", async () => {
  const soon = new Date(NOW.getTime() + 86_400_000).toISOString().slice(0, 10);
  const extra = { paused: true as const,baseUrl: "https://paused.invalid", models: { opus: "vendor/model" }, expiresOn: soon };
  const port = memPort([tokenEntry("a", "token-value-aa", extra)]);
  const called: string[] = [];
  const f = (async (url: string) => (called.push(String(url)), Response.json({}))) as unknown as typeof fetch;
  await refreshCaps(port, { load: () => ({ version: 1, caps: {} }), save: () => {} }, { fetch: f });
  await modelsTick(port, { read: () => ({}), write: () => {} }, (line) => called.push(line), NOW.getTime(), { refresh: async () => ({ added: [], latestChanged: [], ran: false }) });
  await refreshCatalog(port, NOW.getTime(), { force: true, deps: { fetch: f, claudeCodeCosts: () => null } });
  expiryTick({ ...port, expiry: (now) => expiryWarnings({ ...list(), entries: port.entries }, now) }, { read: () => ({}), write: () => {} }, (title) => called.push(title), NOW);
  expect(called.filter((c) => c.includes("paused.invalid") || c.includes("token") || c.includes("expire"))).toEqual([]);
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
