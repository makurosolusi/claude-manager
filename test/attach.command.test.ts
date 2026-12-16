import { afterEach, describe, expect, test } from "bun:test";
import { attachManager } from "../src/commands/attach.command.ts";
import { type AttachIO, terminalIO } from "../src/commands/attach.io.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import type { HostEvent } from "../src/host/host.types.ts";
import { useTempHome } from "./test.home.ts";
import { callAddedSignal } from "./test.sigint.ts";

const ID = "aaaaaaaa-0000-4000-8000-000000000002"; // test-only
const DETACHED = `detached; reattach with claude-manager attach ${ID}\n`;
const noEnsure = async () => ({ started: false, pid: 1 });
const b64 = (s: string | number[]) => Buffer.from(typeof s === "string" ? s : Uint8Array.from(s)).toString("base64");

useTempHome();
const stops: Array<() => unknown> = [];
/** Stops every fake host; awaited, since a Windows pipe frees its name only once it closed. */
const reset = () => Promise.all(stops.splice(0).map((s) => s()));
afterEach(reset);

async function until(pred: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!pred() && Date.now() < end) await Bun.sleep(10);
  expect(pred()).toBe(true);
}

/** A host with just the verbs `attach` uses. `snapshot.keyboard` is who holds the keyboard when the viewer subscribes. */
function fakeHost(o: { mode?: "chat" | "terminal"; keyboard?: string | null; failResize?: boolean } = {}) {
  const calls: Array<{ verb: string; args: Record<string, any> }> = [];
  let push: (e: HostEvent) => void = () => {};
  let subscribed = false;
  const mode = { v: o.mode ?? "terminal" };
  const rec = (v: string, result: unknown) => (args: unknown) => (calls.push({ verb: v, args: args as Record<string, any> }), result as never);
  const handlers: HostHandlers = {
    ping: () => ({ pid: 1, startedAt: "t", uptimeMs: 0, managers: 1, version: "x" }),
    status: (a) => (calls.push({ verb: "status", args: a }), { manager: { id: ID, mode: mode.v } } as never),
    mode: (a) => ((mode.v = "terminal"), rec("mode", { id: ID, mode: "terminal" })(a)),
    "term.subscribe": (a, ctx) => {
      calls.push({ verb: "term.subscribe", args: a });
      push = ctx.push;
      ctx.push({ type: "pty.snapshot", managerId: ID, data: b64("SCREEN"), cols: 80, rows: 24, keyboard: o.keyboard ?? null });
      subscribed = true;
      return { subscribed: true, cols: 80, rows: 24 };
    },
    "term.input": rec("term.input", { accepted: true }),
    "term.resize": o.failResize
      ? (a) => (calls.push({ verb: "term.resize", args: a }), (() => { throw new Error("resize refused"); })())
      : rec("term.resize", { ok: true }),
    "term.keyboard": (a) => (calls.push({ verb: "term.keyboard", args: a }), { holder: a.take ? a.by : null }),
  };
  const server = serveHost({ handlers, log: () => {} });
  stops.push(() => server.stop());
  const verbs = () => calls.map((c) => c.verb + (c.verb === "term.keyboard" ? `:${c.args.take}` : ""));
  return { calls, verbs, push: (e: HostEvent) => push(e), ready: () => subscribed };
}

function fakeIO(o: { canAsk?: boolean; answers?: string[]; throwOnOut?: boolean } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const raw: boolean[] = [];
  const asked: string[] = [];
  const h = { input: (_b: Uint8Array) => {}, resize: () => {}, signal: () => {} };
  const size = { cols: 100, rows: 30 };
  const io: AttachIO = {
    canAsk: o.canAsk ?? true,
    out: (d) => {
      if (o.throwOnOut && out.length > 0) throw new Error("stdout broke");
      out.push(typeof d === "string" ? d : Buffer.from(d).toString());
    },
    err: (t) => void err.push(t),
    ask: async (q) => (asked.push(q), o.answers?.shift() ?? ""),
    size: () => ({ ...size }),
    setRaw: (on) => void raw.push(on),
    onInput: (fn) => void (h.input = fn),
    onResize: (fn) => void (h.resize = fn),
    onSignal: (fn) => void (h.signal = fn),
  };
  return { io, h, size, raw, asked, out: () => out.join(""), err: () => err.join("") };
}

const run = (args: string[], t: ReturnType<typeof fakeIO>) => attachManager([ID, ...args], { ensure: noEnsure, io: t.io });

describe("attach", () => {
  test("writes the snapshot, nudges a redraw, forwards input, and Ctrl-] releases the keyboard and restores the tty", async () => {
    const host = fakeHost();
    const t = fakeIO();
    const done = run([], t);
    await until(() => t.raw.length === 1);
    expect(t.out()).toBe("SCREEN");
    const sizes = host.calls.filter((c) => c.verb === "term.resize").map((c) => [c.args.cols, c.args.rows]);
    expect(sizes).toEqual([[99, 30], [100, 30]]);
    expect(host.verbs().slice(0, 4)).toEqual(["status", "term.subscribe", "term.keyboard:true", "term.resize"]);
    t.h.input(Buffer.concat([Buffer.from("ls"), Buffer.from([0x1d]), Buffer.from("ignored")]));
    expect(await done).toBe(0);
    const input = host.calls.filter((c) => c.verb === "term.input");
    expect(input.map((c) => c.args.data)).toEqual([b64("ls")]);
    expect(host.verbs().at(-1)).toBe("term.keyboard:false");
    expect(t.raw).toEqual([true, false]);
    expect(t.out()).toBe(`SCREEN${DETACHED}`);
  });

  test("forwards live output and resize events", async () => {
    const host = fakeHost();
    const t = fakeIO();
    const done = run([], t);
    await until(() => t.raw.length === 1);
    host.push({ type: "pty", managerId: ID, data: b64("more") });
    await until(() => t.out().endsWith("more"));
    t.size.cols = 120;
    t.size.rows = 40;
    t.h.resize();
    await until(() => host.calls.some((c) => c.verb === "term.resize" && c.args.cols === 120));
    t.h.input(Buffer.from([0x1d]));
    expect(await done).toBe(0);
  });

  test("restores raw mode when something throws after raw mode is on", async () => {
    const host = fakeHost();
    const t = fakeIO({ throwOnOut: true });
    const done = run([], t);
    await until(() => t.raw.length === 1);
    host.push({ type: "pty", managerId: ID, data: b64("boom") });
    expect(await done).toBe(1);
    expect(t.raw).toEqual([true, false]);
    expect(t.err()).toContain("stdout broke");
  });

  test("SIGTERM detaches with the keyboard released and the tty restored", async () => {
    const host = fakeHost();
    const t = fakeIO();
    const done = run([], t);
    await until(() => t.raw.length === 1);
    t.h.signal();
    expect(await done).toBe(130);
    expect(t.raw).toEqual([true, false]);
    expect(host.verbs().at(-1)).toBe("term.keyboard:false");
  });

  test("the real terminal IO traps SIGHUP with SIGINT and SIGTERM, and drops them on close", () => {
    const before = process.listenerCount("SIGHUP");
    const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
    const was = Object.fromEntries(signals.map((s) => [s, process.listeners(s)]));
    const io = terminalIO();
    let hits = 0;
    io.onSignal(() => hits++);
    for (const s of signals) callAddedSignal(s, was[s]!); // never process.emit: bun test's own SIGINT handler would exit 130
    expect(hits).toBe(3);
    io.close?.();
    expect(process.listenerCount("SIGHUP")).toBe(before);
  });

  test("a SIGHUP-style signal releases the keyboard and restores the tty", async () => {
    const host = fakeHost();
    const t = fakeIO();
    const done = run([], t);
    await until(() => t.raw.length === 1);
    t.h.signal(); // terminalIO routes SIGHUP to the same handler as SIGINT/SIGTERM
    expect(await done).toBe(130);
    expect(t.raw).toEqual([true, false]);
    expect(host.verbs().at(-1)).toBe("term.keyboard:false");
  });

  test("a resize that fails after the take still releases the keyboard", async () => {
    const host = fakeHost({ failResize: true });
    const t = fakeIO();
    expect(await run([], t)).toBe(1);
    expect(t.err()).toContain("resize refused");
    expect(host.verbs()).toContain("term.keyboard:true");
    expect(host.verbs().at(-1)).toBe("term.keyboard:false");
    expect(t.raw).toEqual([]);
  });

  test("a 100 KiB paste goes out as two term.input calls, in order, with every byte", async () => {
    const host = fakeHost();
    const t = fakeIO();
    const done = run([], t);
    await until(() => t.raw.length === 1);
    const paste = Buffer.alloc(100 * 1024, "ab");
    t.h.input(paste);
    await until(() => host.calls.filter((c) => c.verb === "term.input").length === 2);
    t.h.input(Buffer.from([0x1d]));
    expect(await done).toBe(0);
    const sent = host.calls.filter((c) => c.verb === "term.input").map((c) => Buffer.from(c.args.data, "base64"));
    expect(sent.map((b) => b.length)).toEqual([64 * 1024, 36 * 1024]);
    expect(Buffer.concat(sent).equals(paste)).toBe(true);
  });

  test("pty.exit: owner is exit 0, a crash is exit 1 with the reason", async () => {
    for (const [reason, code] of [["owner", 0], ["crash", 1]] as const) {
      const host = fakeHost();
      const t = fakeIO();
      const done = run([], t);
      await until(() => t.raw.length === 1);
      host.push({ type: "pty.exit", managerId: ID, reason });
      expect(await done).toBe(code);
      expect(t.raw).toEqual([true, false]);
      expect(t.out() + t.err()).toContain(`terminal ended (${reason})`);
      await reset();
    }
  });

  test("chat mode: y switches to terminal, n and a non-TTY do not", async () => {
    const host = fakeHost({ mode: "chat" });
    const yes = fakeIO({ answers: ["y"] });
    const done = run([], yes);
    await until(() => yes.raw.length === 1);
    expect(yes.asked).toEqual(["Switch to terminal mode? [y/N] "]);
    expect(host.calls.find((c) => c.verb === "mode")?.args).toMatchObject({ managerId: ID, mode: "terminal", by: "cli" });
    yes.h.input(Buffer.from([0x1d]));
    expect(await done).toBe(0);

    await reset();
    const no = fakeHost({ mode: "chat" });
    const declined = fakeIO({ answers: ["n"] });
    expect(await run([], declined)).toBe(1);
    expect(no.verbs()).toEqual(["status"]);

    await reset();
    const pipe = fakeHost({ mode: "chat" });
    const t = fakeIO({ canAsk: false });
    expect(await run([], t)).toBe(1);
    expect(t.err()).toContain(`claude-manager attach ${ID} --switch`);
    expect(pipe.verbs()).toEqual(["status"]);

    await reset();
    const auto = fakeHost({ mode: "chat" });
    const sw = fakeIO({ canAsk: false });
    const swDone = run(["--switch"], sw);
    await until(() => sw.raw.length === 1);
    expect(auto.verbs()[1]).toBe("mode");
    sw.h.input(Buffer.from([0x1d]));
    expect(await swDone).toBe(0);
  });

  test("keyboard held by someone else: message and exit 1; --take takes it anyway", async () => {
    const host = fakeHost({ keyboard: "web" });
    const t = fakeIO();
    expect(await run([], t)).toBe(1);
    expect(t.err()).toContain("keyboard held by web; use --take to take it");
    expect(host.verbs()).not.toContain("term.keyboard:true");
    expect(t.raw).toEqual([]);

    await reset();
    const forced = fakeHost({ keyboard: "web" });
    const f = fakeIO();
    const done = run(["--take"], f);
    await until(() => f.raw.length === 1);
    expect(forced.verbs()).toContain("term.keyboard:true");
    f.h.input(Buffer.from([0x1d]));
    expect(await done).toBe(0);
  });
});
