import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { hostCall, hostStream } from "../src/host/host.client.ts";
import { guardHandlers, Subscribers } from "../src/host/host.dispatch.ts";
import { serveHost, type HandlerContext } from "../src/host/host.socket.ts";
import { RELAY_PENDING_MAX, termHandlers, TERM_INPUT_MAX_BYTES, type TermRegistry } from "../src/host/host.term.verbs.ts";
import type { HostEvent, ManagerRecord, PermissionDecision } from "../src/host/host.types.ts";
import type { TerminalHandle } from "../src/host/manager.types.ts";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { PtyProcess } from "../src/host/pty.process.ts";
import { useTempHome } from "./test.home.ts";
import { sockIn } from "./test.platform.ts";

const FAKE_TUI = join(import.meta.dir, "fixtures", "fake-tui.ts");

const root = mkdtempSync(join(tmpdir(), "htv-"));
const stops: (() => void)[] = [];
afterAll(() => {
  for (const s of stops) s();
  rmSync(root, { recursive: true, force: true });
});

/** A fake terminal child: records writes, lets the test emit data/exit. */
function fakeTerm() {
  let holder: string | null = null;
  const data = new Set<(b64: string) => void>();
  const exit = new Set<(r: string) => void>();
  const writes: string[] = [];
  const handle: TerminalHandle = {
    snapshot: () => ({ data: Buffer.from("scroll").toString("base64"), cols: 80, rows: 24, keyboard: holder }),
    onData: (cb) => (data.add(cb), () => void data.delete(cb)),
    onExit: (cb) => (exit.add(cb), () => void exit.delete(cb)),
    write: (b) => (writes.push(Buffer.from(b).toString()), true),
    resize: () => true,
    take: (by, on) => (on ? (holder = by) : holder === by ? (holder = null) : holder),
    keyboardHolder: () => holder,
  };
  return { handle, data, exit, writes };
}

function setup(o: { live?: boolean; stopping?: () => boolean } = {}) {
  const term = fakeTerm();
  const recs: Record<string, ManagerRecord> = {
    t1: { id: "t1", mode: "terminal" } as ManagerRecord,
    c1: { id: "c1", mode: "chat" } as ManagerRecord,
  };
  let live = o.live ?? true;
  const resolved: string[] = [];
  const pending = new Map<string, (d: PermissionDecision) => void>();
  const modeCalls: { id: string; mode: string; force?: boolean }[] = [];
  const reg = {
    status: (id: string) => {
      const manager = recs[id];
      if (!manager) throw new CliError(`no manager ${id}`, 1, "not_found");
      return { manager };
    },
    terminal: (id: string) => (id === "t1" && live ? term.handle : null),
    resume: async (id: string) => ((live = true), recs[id]!),
    setMode: async (id: string, mode: ManagerRecord["mode"], _by: string, force?: boolean) => (modeCalls.push({ id, mode, force }), { ...recs[id]!, mode }),
    relayApproval: (_id: string, req: { toolName: string }) => {
      const approval = { id: `a-${req.toolName}` };
      const wait = new Promise<PermissionDecision>((r) => pending.set(approval.id, r));
      return { approval, wait };
    },
    resolveTerminal: (id: string, shutdown?: boolean) => void resolved.push(shutdown ? `${id} (shutdown)` : id),
  } as unknown as TermRegistry;
  const subs = new Subscribers();
  const h = termHandlers(reg, subs, o.stopping);
  const ctx = (got: HostEvent[] = [], closers: (() => void)[] = []): HandlerContext => ({ conn: {}, push: (e) => void got.push(e), onClose: (fn) => void closers.push(fn) });
  return { h, term, ctx, resolved, pending, modeCalls };
}

const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64");

describe("term verbs", () => {
  test("term.subscribe pushes the snapshot first, then live pty frames and the exit; closing stops them", async () => {
    const { h, term, ctx } = setup();
    const got: HostEvent[] = [];
    const closers: (() => void)[] = [];
    expect(await h["term.subscribe"]!({ managerId: "t1" }, ctx(got, closers))).toEqual({ subscribed: true, cols: 80, rows: 24 });
    for (const cb of term.data) cb(b64("hi"));
    for (const cb of term.exit) cb("owner");
    expect(got.map((e) => e.type)).toEqual(["pty.snapshot", "pty", "pty.exit"]);
    expect(got[0]).toMatchObject({ managerId: "t1", data: b64("scroll"), cols: 80, rows: 24, keyboard: null });
    for (const fn of closers) fn();
    expect(term.data.size + term.exit.size).toBe(0);
  });

  test("viewing a suspended terminal manager never spawns: 409", async () => {
    const { h, ctx } = setup({ live: false });
    expect(() => h["term.subscribe"]!({ managerId: "t1" }, ctx())).toThrow("has no live terminal");
  });

  test("unknown manager is 404, a chat-mode manager 409", async () => {
    const { h, ctx } = setup();
    expect(() => h["term.subscribe"]!({ managerId: "nope" }, ctx())).toThrow(expect.objectContaining({ reason: "not_found" }));
    expect(() => h["term.input"]!({ managerId: "c1", data: b64("x"), by: "d1" }, ctx())).toThrow("not in terminal mode");
  });

  test("input and resize are refused without the keyboard, accepted for its holder", async () => {
    const { h, term, ctx } = setup();
    expect(() => h["term.input"]!({ managerId: "t1", data: b64("ls\r"), by: "d1" }, ctx())).toThrow("take the keyboard first");
    await h["term.keyboard"]!({ managerId: "t1", by: "d2", take: true }, ctx());
    expect(() => h["term.input"]!({ managerId: "t1", data: b64("ls\r"), by: "d1" }, ctx())).toThrow("keyboard held by d2");
    expect(() => h["term.resize"]!({ managerId: "t1", cols: 100, rows: 30, by: "d1" }, ctx())).toThrow("keyboard held by d2");
    expect(await h["term.input"]!({ managerId: "t1", data: b64("ls\r"), by: "d2" }, ctx())).toEqual({ accepted: true });
    expect(await h["term.resize"]!({ managerId: "t1", cols: 100, rows: 30, by: "d2" }, ctx())).toEqual({ ok: true });
    expect(term.writes).toEqual(["ls\r"]);
  });

  test("size limits: input over 64 KiB, cols outside 1-500 and rows outside 1-200 are 400", async () => {
    const { h, ctx } = setup();
    await h["term.keyboard"]!({ managerId: "t1", by: "d1", take: true }, ctx());
    const over = { managerId: "t1", data: b64(Buffer.alloc(TERM_INPUT_MAX_BYTES + 1)), by: "d1" };
    expect(() => h["term.input"]!(over, ctx())).toThrow(expect.objectContaining({ reason: "invalid" }));
    expect(await h["term.input"]!({ ...over, data: b64(Buffer.alloc(TERM_INPUT_MAX_BYTES)) }, ctx())).toEqual({ accepted: true });
    for (const [cols, rows] of [[0, 24], [501, 24], [80, 0], [80, 201], [80.5, 24]] as const) {
      expect(() => h["term.resize"]!({ managerId: "t1", cols, rows, by: "d1" }, ctx())).toThrow(expect.objectContaining({ reason: "invalid" }));
    }
    expect(await h["term.resize"]!({ managerId: "t1", cols: 500, rows: 200, by: "d1" }, ctx())).toEqual({ ok: true });
  });

  test("taking the keyboard broadcasts pty.keyboard to every term viewer; a suspended manager is resumed first", async () => {
    const { h, ctx } = setup({ live: false });
    expect(() => h["term.subscribe"]!({ managerId: "t1" }, ctx())).toThrow();
    expect(await h["term.keyboard"]!({ managerId: "t1", by: "d1", take: true }, ctx())).toEqual({ holder: "d1" });
    const a: HostEvent[] = [];
    const b: HostEvent[] = [];
    await h["term.subscribe"]!({ managerId: "t1" }, ctx(a));
    await h["term.subscribe"]!({ managerId: "t1" }, ctx(b));
    await h["term.keyboard"]!({ managerId: "t1", by: "d2", take: true }, ctx());
    await h["term.keyboard"]!({ managerId: "t1", by: "d2", take: false }, ctx());
    for (const got of [a, b]) {
      expect(got.filter((e) => e.type === "pty.keyboard")).toEqual([
        { type: "pty.keyboard", managerId: "t1", holder: "d2" },
        { type: "pty.keyboard", managerId: "t1", holder: null },
      ]);
    }
  });

  test("mode validates and calls setMode", async () => {
    const { h, ctx } = setup();
    expect(() => h.mode!({ managerId: "c1", mode: "tui" as never, by: "d1" }, ctx())).toThrow('mode must be "chat" or "terminal"');
    expect(await h.mode!({ managerId: "c1", mode: "terminal", by: "d1" }, ctx())).toMatchObject({ id: "c1", mode: "terminal" });
  });

  test("mode passes force through (only a literal true)", async () => {
    const { h, ctx, modeCalls } = setup();
    await h.mode!({ managerId: "c1", mode: "chat", by: "d1", force: true } as never, ctx());
    await h.mode!({ managerId: "c1", mode: "chat", by: "d1" }, ctx());
    expect(modeCalls.map((c) => c.force)).toEqual([true, false]);
  });

  test("while the host stops, mode and term input are 409; term.subscribe still works", async () => {
    const { h, ctx } = setup();
    const g = guardHandlers(h, () => true);
    expect(() => g.mode!({ managerId: "t1", mode: "chat", by: "d1" }, ctx())).toThrow("shutting down");
    expect(() => g["term.keyboard"]!({ managerId: "t1", by: "d1", take: true }, ctx())).toThrow("shutting down");
    expect(await g["term.subscribe"]!({ managerId: "t1" }, ctx())).toMatchObject({ subscribed: true });
  });
});

describe("approval.request relay", () => {
  test("resolves with the owner's allow or deny; a reply after the answer never resolves the terminal", async () => {
    const { h, ctx, pending, resolved } = setup();
    const closers: (() => void)[] = [];
    const allow = h["approval.request"]!({ sessionId: "t1", toolName: "Bash", input: { command: "ls" } }, ctx([], closers));
    const deny = h["approval.request"]!({ sessionId: "t1", toolName: "Edit", input: {} }, ctx([], closers));
    pending.get("a-Bash")!({ behavior: "allow", updatedInput: { command: "ls" } });
    pending.get("a-Edit")!({ behavior: "deny", message: "no" });
    expect(await allow).toEqual({ behavior: "allow", updatedInput: { command: "ls" } });
    expect(await deny).toEqual({ behavior: "deny", message: "no" });
    for (const fn of closers) fn();
    expect(resolved).toEqual([]);
  });

  test("a chat-mode manager is 409 and an unknown one 404", async () => {
    const { h, ctx } = setup();
    await expect(h["approval.request"]!({ sessionId: "c1", toolName: "Bash", input: {} }, ctx())).rejects.toMatchObject({ reason: "conflict", message: "manager c1 is not in terminal mode" });
    await expect(h["approval.request"]!({ sessionId: "nope", toolName: "Bash", input: {} }, ctx())).rejects.toMatchObject({ reason: "not_found" });
  });

  test("more than RELAY_PENDING_MAX waiting approvals is 429; answering one frees a slot", async () => {
    const { h, ctx, pending } = setup();
    const calls = Array.from({ length: RELAY_PENDING_MAX }, (_, i) => h["approval.request"]!({ sessionId: "t1", toolName: `T${i}`, input: {} }, ctx()));
    await expect(h["approval.request"]!({ sessionId: "t1", toolName: "over", input: {} }, ctx())).rejects.toMatchObject({ exitCode: 429 });
    pending.get("a-T0")!({ behavior: "deny", message: "no" });
    await calls[0];
    const next = h["approval.request"]!({ sessionId: "t1", toolName: "again", input: {} }, ctx());
    pending.get("a-again")!({ behavior: "deny", message: "no" });
    expect(await next).toEqual({ behavior: "deny", message: "no" });
    for (let i = 1; i < RELAY_PENDING_MAX; i++) pending.get(`a-T${i}`)!({ behavior: "deny", message: "no" });
    await Promise.all(calls);
  });

  test("a connection closed before the answer means the TUI answered: resolveTerminal", async () => {
    const { h, ctx, resolved } = setup();
    const closers: (() => void)[] = [];
    void h["approval.request"]!({ sessionId: "t1", toolName: "Bash", input: {} }, ctx([], closers));
    for (const fn of closers) fn();
    expect(resolved).toEqual(["a-Bash"]);
  });

  test("a connection the host shutdown closed is resolved as the shutdown, not as a terminal answer", async () => {
    const { h, ctx, resolved } = setup({ stopping: () => true });
    const closers: (() => void)[] = [];
    void h["approval.request"]!({ sessionId: "t1", toolName: "Bash", input: {} }, ctx([], closers));
    for (const fn of closers) fn();
    expect(resolved).toEqual(["a-Bash (shutdown)"]);
  });

  test("over the socket: the reply carries the decision, and a client that hangs up resolves the terminal", async () => {
    const { h, pending, resolved } = setup();
    const path = sockIn(root, "a.sock");
    const server = serveHost({ handlers: h, path, log: () => {} });
    stops.push(() => server.stop());
    const call = hostCall({ verb: "approval.request", args: { sessionId: "t1", toolName: "Bash", input: {} } }, { path });
    while (!pending.has("a-Bash")) await Bun.sleep(5);
    pending.get("a-Bash")!({ behavior: "deny", message: "denied by owner" });
    expect(await call).toEqual({ behavior: "deny", message: "denied by owner" });
    pending.clear();
    const gaveUp = hostCall({ verb: "approval.request", args: { sessionId: "t1", toolName: "Bash", input: {} } }, { path, timeoutMs: 100 });
    await expect(gaveUp).rejects.toThrow("did not answer");
    const end = Date.now() + 2000;
    while (!resolved.length && Date.now() < end) await Bun.sleep(5);
    expect(resolved).toEqual(["a-Bash"]);
  });
});

describe("term verbs on the real registry (fake TUI)", () => {
  const home = useTempHome();
  const regs: ManagerRegistry[] = [];
  afterEach(async () => void (await Promise.all(regs.splice(0).map((r) => r.stopAll()))));

  test("taking the keyboard resumes a suspended terminal manager; input reaches the TUI; the relay resolves", async () => {
    const cwd = join(home.home, "proj");
    mkdirSync(cwd, { recursive: true });
    const rec: ManagerRecord = {
      id: crypto.randomUUID(), cwd, projectKey: cwd, brainKey: cwd, agent: "manager", mode: "terminal", pinned: false, status: "suspended",
      transcriptPath: null, createdAt: new Date().toISOString(), lastEventAt: null, pid: null, exit: null, restarts: [],
    };
    const approvals = new Approvals({ timeoutMin: 0, audit: () => null });
    const reg = new ManagerRegistry({
      claudeBin: ["bun"], approvals, env: { PATH: process.env.PATH ?? "" }, onEvent: () => {}, settings: { ...MANAGERS_DEFAULTS },
      loadSnapshot: () => null, save: () => undefined, state: { version: 1, managers: [rec], pins: {} }, log: () => undefined,
      findTranscript: () => null, restore: async () => {},
      ptySpawn: (_cmd, opts) => PtyProcess.spawn(["bun", FAKE_TUI], opts), // test-only: the fake TUI ignores claude's argv
    });
    regs.push(reg);
    const h = termHandlers(reg, new Subscribers());
    const got: HostEvent[] = [];
    const c = { conn: {}, push: (e: HostEvent) => void got.push(e), onClose: () => {} };
    expect(() => h["term.subscribe"]!({ managerId: rec.id }, c)).toThrow("has no live terminal"); // viewing never spawns
    expect(await h["term.keyboard"]!({ managerId: rec.id, by: "d1", take: true }, c)).toEqual({ holder: "d1" });
    expect(await h["term.subscribe"]!({ managerId: rec.id }, c)).toMatchObject({ subscribed: true });
    expect(got[0]!.type).toBe("pty.snapshot");
    const text = () => got.flatMap((e) => (e.type === "pty" || e.type === "pty.snapshot" ? [Buffer.from(e.data, "base64").toString()] : [])).join("");
    const until = async (pred: () => boolean) => {
      for (const end = Date.now() + 5000; !pred() && Date.now() < end; ) await Bun.sleep(10);
      return pred();
    };
    expect(await until(() => text().includes("SIZE"))).toBe(true);
    expect(await h["term.input"]!({ managerId: rec.id, data: b64("x"), by: "d1" }, c)).toEqual({ accepted: true });
    expect(await until(() => text().includes("IN 78"))).toBe(true);

    const relay = h["approval.request"]!({ sessionId: rec.id, toolName: "Bash", input: { command: "ls" } }, c);
    const pendingId = approvals.pending()[0]!.id;
    approvals.answer(pendingId, "owner", "allow");
    expect(await relay).toMatchObject({ behavior: "allow" });
  });
});

describe("hostStream", () => {
  test("term.subscribe over the socket: snapshot then pty frames reach onEvent", async () => {
    const { h, term } = setup();
    const path = sockIn(root, "s.sock");
    const server = serveHost({ handlers: h, path, log: () => {} });
    stops.push(() => server.stop());
    const got: HostEvent[] = [];
    const errors: Error[] = [];
    const close = hostStream({ verb: "term.subscribe", args: { managerId: "t1" } }, { path, onEvent: (e) => got.push(e), onError: (e) => errors.push(e) });
    const end = Date.now() + 3000;
    while (!term.data.size && Date.now() < end) await Bun.sleep(5);
    for (const cb of term.data) cb(b64("frame"));
    while (got.length < 2 && Date.now() < end) await Bun.sleep(5);
    expect(got.map((e) => e.type)).toEqual(["pty.snapshot", "pty"]);
    expect(errors).toEqual([]);
    close();
    while (term.data.size && Date.now() < end) await Bun.sleep(5);
    expect(term.data.size).toBe(0);
  });

  test("an error reply goes to onError", async () => {
    const { h } = setup();
    const path = sockIn(root, "e.sock");
    const server = serveHost({ handlers: h, path, log: () => {} });
    stops.push(() => server.stop());
    const errors: Error[] = [];
    const close = hostStream({ verb: "term.subscribe", args: { managerId: "c1" } }, { path, onEvent: () => {}, onError: (e) => errors.push(e) });
    const end = Date.now() + 3000;
    while (!errors.length && Date.now() < end) await Bun.sleep(5);
    expect(errors[0]).toMatchObject({ status: 409, message: "manager c1 is not in terminal mode" });
    close();
  });
});
