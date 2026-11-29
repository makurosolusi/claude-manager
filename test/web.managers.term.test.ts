import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Approval } from "../src/host/approvals.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { ApprovalCard } from "../src/web/components/approval.card.tsx";
import { SessionHeader } from "../src/web/components/manager.session.header.tsx";
import { emptyView, mergeSnapshot, reduceView } from "../src/web/components/manager.session.model.tsx";
import { holderText, TerminalBar } from "../src/web/components/manager.terminal.view.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { applyEvent, emptyChat, needsYou, type WireEvent } from "../src/web/lib/managers.model.ts";
import { ManagersSocket, type SocketLike } from "../src/web/lib/managers.socket.ts";
import { b64ToBytes, bytesToB64, emptyTerm, hasKeyboard, MODE_SWITCH_BODY, reduceTerm, setMode, TAKING, type TermInput, type TermState } from "../src/web/lib/managers.term.ts";
import { isSyntheticTurnEnd } from "../src/web/lib/managers.turn.ts";
import { fitGrid, FIT_MAX, FIT_MIN } from "../src/web/lib/terminal.fit.ts";

// test-only fixtures
const ID = "11111111-1111-4111-8111-111111111111";
const rec = (over: Partial<ManagerRecord> = {}): ManagerRecord => ({
  id: ID, cwd: "/Users/me/acme/web", projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: false,
  status: "waiting", transcriptPath: null, createdAt: "2026-11-28T10:00:00Z", lastEventAt: null, pid: 1, exit: null, restarts: [], ...over,
});
const approval = (over: Partial<Approval> = {}): Approval => ({
  id: "a1", managerId: ID, requestId: "r1", tool: "Bash", kind: "tool", input: {}, createdAt: "2026-11-28T10:01:00Z", expiresAt: null, status: "pending", ...over,
});
const turnEnd = (costUsd: number, durationMs: number, uuid: string | null = null) =>
  ({ type: "turn_end", subtype: "success", isError: false, costUsd, durationMs, terminalReason: null, userMessageUuid: uuid }) as WireEvent;
const run = (...frames: TermInput[]): TermState => frames.reduce(reduceTerm, emptyTerm());
const snapshot = (keyboard: string | null = null): TermInput => ({ type: "pty.snapshot", cols: 100, rows: 30, keyboard });
const noop = () => {};

// The cached /api/session is module state shared by every test file in the process; a read-only one left behind hides the card buttons.
beforeEach(resetSession);

describe("base64 framing", () => {
  test("every byte value survives the round trip", () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(b64ToBytes(bytesToB64(all))).toEqual(all);
  });

  test("typed text is sent as UTF-8; a chunk split inside a character stays raw bytes", () => {
    const text = "héllo ✓\u001b[A";
    const bytes = b64ToBytes(bytesToB64(text));
    expect(new TextDecoder().decode(bytes)).toBe(text);
    // The PTY can cut "✓" (e2 9c 93) across two chunks: decoding to bytes, never to text, keeps both halves intact for xterm.
    const check = new TextEncoder().encode("✓");
    const [a, b] = [bytesToB64(check.slice(0, 1)), bytesToB64(check.slice(1))];
    expect([...b64ToBytes(a), ...b64ToBytes(b)]).toEqual([...check]);
  });
});

describe("terminal frame reducer", () => {
  test("a snapshot sets the PTY size and holder; an exit ends it until a resubscribe", () => {
    let s = run(snapshot("loopback"));
    expect(s).toMatchObject({ cols: 100, rows: 30, holder: "loopback", live: true, exit: null });
    s = reduceTerm(s, { type: "pty.exit", reason: "exited" });
    expect(s).toMatchObject({ exit: "exited", holder: null, live: false });
    s = reduceTerm(s, { type: "resubscribe" });
    expect(s.exit).toBeNull();
    expect(reduceTerm(s, snapshot()).live).toBe(true);
  });

  test("terror shows inline; a 403 turns the view read-only for good", () => {
    let s = reduceTerm(run(snapshot()), { type: "terror", error: "manager m1 has no live terminal", status: 409 });
    expect(s.error).toEqual({ text: "manager m1 has no live terminal", status: 409 });
    expect(s.viewOnly).toBe(false);
    s = reduceTerm(s, { type: "terror", error: "terminal input is off for paired devices", status: 403 });
    expect(s.viewOnly).toBe(true);
    expect(reduceTerm(s, snapshot()).viewOnly).toBe(true);
  });
});

describe("keyboard and view-only state", () => {
  test("taking the keyboard: optimistic until the server names the holder; another device taking it ends it", () => {
    let s = reduceTerm(run(snapshot()), { type: "take", take: true });
    expect(s.me).toBe(TAKING);
    expect(hasKeyboard(s)).toBe(true);
    s = reduceTerm(s, { type: "pty.keyboard", holder: "loopback" });
    expect(s.me).toBe("loopback");
    expect(hasKeyboard(s)).toBe(true);
    s = reduceTerm(s, { type: "pty.keyboard", holder: "dev-phone" });
    expect(hasKeyboard(s)).toBe(false);
    expect(holderText(s, { "dev-phone": "Pixel 9" })).toBe("Keyboard: Pixel 9");
  });

  test("a refused take does not leave this tab thinking it types", () => {
    const s = reduceTerm(reduceTerm(run(snapshot()), { type: "take", take: true }), { type: "terror", error: "forbidden", status: 403 });
    expect(hasKeyboard(s)).toBe(false);
    expect(s.viewOnly).toBe(true);
  });

  test("with ready.you this tab types only while holder === you", () => {
    const you = (id: string | null): TermInput => ({ type: "you", you: id });
    const took = (id: string) => run(you(id), snapshot(), { type: "take", take: true }, { type: "pty.keyboard", holder: id });
    expect(hasKeyboard(took("dev-phone"))).toBe(true);
    expect(holderText(took("dev-phone"), {})).toBe("You have the keyboard");
    // A paired device's keyboard id is the device itself (every tab of it); local tabs each get their own loopback#<tag>.
    expect(hasKeyboard(run(you("dev-phone"), snapshot("dev-phone")))).toBe(true);
    expect(hasKeyboard(run(you("dev-phone"), snapshot("loopback#a1b2c3d4")))).toBe(false);
    expect(holderText(run(you("dev-phone"), snapshot("loopback#a1b2c3d4")), {})).toBe("Keyboard: this computer");
    expect(hasKeyboard(run(you("dev-phone"), snapshot()))).toBe(false);
    expect(hasKeyboard(reduceTerm(took("dev-phone"), { type: "pty.keyboard", holder: "loopback" }))).toBe(false);
    // Taking is still optimistic until the server names the holder.
    expect(hasKeyboard(run(you("dev-phone"), snapshot(), { type: "take", take: true }))).toBe(true);
    // An older host sends no `you`: the take-click path still decides.
    expect(hasKeyboard(run(you(null), snapshot("loopback")))).toBe(false);
  });

  test("holder text", () => {
    expect(holderText(run(snapshot()), {})).toBe("Nobody has the keyboard");
    expect(holderText(run(snapshot("loopback")), {})).toBe("Keyboard: this computer");
    expect(holderText(run(snapshot(), { type: "take", take: true }), {})).toBe("You have the keyboard");
  });

  const bar = (state: TermState, readOnly = false) => renderToStaticMarkup(createElement(TerminalBar, { state, readOnly, deviceNames: {}, onTake: noop, onResume: noop }));

  test("Take keyboard, Release keyboard, and View only for read-only or refused clients", () => {
    expect(bar(run(snapshot()))).toContain(">Take keyboard<");
    expect(bar(run(snapshot(), { type: "take", take: true }))).toContain(">Release keyboard<");
    for (const html of [bar(run(snapshot()), true), bar(run(snapshot(), { type: "terror", error: "no", status: 403 }))]) {
      expect(html).toContain("View only");
      expect(html).not.toContain("Take keyboard");
    }
    expect(bar(run(snapshot()))).toContain("max-sm:min-h-11");
  });

  test("an exit shows the reason with Resume; read-only gets no Resume", () => {
    const ended = run(snapshot(), { type: "pty.exit", reason: "crash" });
    expect(bar(ended)).toContain("Terminal ended: crash");
    expect(bar(ended)).toContain("Resume");
    expect(bar(ended, true)).not.toContain("Resume");
    expect(bar(run(snapshot(), { type: "terror", error: "busy", status: 400 }))).not.toContain("Resume");
  });

  test("terminal and error text render as text, never HTML", () => {
    const html = bar(run(snapshot(), { type: "terror", error: "<img src=x onerror=alert(1)>", status: 409 }));
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });
});

describe("mode switch", () => {
  const header = (mode: ManagerRecord["mode"], over: object = {}) => renderToStaticMarkup(createElement(SessionHeader, {
    manager: rec({ mode }), costUsd: 0, running: false, readOnly: false, busy: null, onInterrupt: noop, onStop: noop, onPin: noop, onResume: noop, onRename: noop, onForget: noop, onMode: noop, ...over,
  }));

  test("the menu offers the other mode, enabled, with a confirm that explains the restart", () => {
    const chat = header("chat");
    expect(chat).toMatch(/<button type="button"(?![^>]*disabled="")[^>]*>Switch to terminal<\/button>/);
    expect(chat).toContain(MODE_SWITCH_BODY);
    expect(chat).toContain("Pending approvals are denied and the manager restarts in the other mode.");
    expect(header("terminal")).toMatch(/>Switch to chat<\/button>/);
    expect(chat).not.toContain("coming in v0.6.1");
    expect(header("chat", { busy: "mode" })).toMatch(/<button type="button"[^>]*disabled=""[^>]*>Switch to terminal<\/button>/);
    expect(header("chat", { readOnly: true })).not.toContain("Switch to");
  });

  test("the cost never shrinks behind the buttons: the status row wraps and the cost keeps its width", () => {
    const html = header("chat", { costUsd: 0.5 });
    expect(html).toContain('class="shrink-0 tabular-nums">$0.50<');
    expect(html).toMatch(/class="[^"]*flex-wrap[^"]*"><span/);
  });

  describe("setMode", () => {
    const realFetch = globalThis.fetch;
    let calls: { url: string; init: RequestInit }[];
    beforeEach(() => {
      calls = [];
      resetSession();
      globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
        calls.push({ url, init });
        return new Response(JSON.stringify(url === "/api/session" ? { write: true, token: "tok" } : rec({ mode: "terminal" })), { status: 200 });
      }) as unknown as typeof fetch;
    });
    afterEach(() => { globalThis.fetch = realFetch; });

    test("posts the mode to /api/managers/:id/mode with the token", async () => {
      const r = await setMode(ID, "terminal");
      const w = calls.find((c) => c.url === `/api/managers/${ID}/mode`)!;
      expect(w.init.method).toBe("POST");
      expect(JSON.parse(String(w.init.body))).toEqual({ mode: "terminal" });
      expect((w.init.headers as Record<string, string>)["X-CM-Token"]).toBe("tok");
      expect(r.mode).toBe("terminal");
    });
  });
});

describe("terminal approvals", () => {
  const card = (a: Approval, extra: object = {}) => renderToStaticMarkup(createElement(ApprovalCard, { approval: a, deviceNames: {}, ...extra }));

  test("one card: Waiting in terminal and Open terminal to the session, no Allow or Deny", () => {
    const html = card(approval({ kind: "terminal", tool: "Bash" }));
    expect(html).toContain("Waiting in terminal");
    expect(html).toContain(`href="#/managers/${ID}"`);
    expect(html).toContain(">Open terminal<");
    expect(html).not.toContain(">Allow<");
    expect(html).not.toContain(">Deny<");
  });

  test("the inbox lists it as Waiting in terminal with Open terminal", () => {
    const [item] = needsYou([approval({ kind: "terminal" })], [], [rec({ status: "needs_you" })]);
    expect(item).toMatchObject({ kind: "approval", title: "Waiting in terminal", action: { verb: "open", label: "Open terminal" } });
  });

  test("a prompt the TUI answered collapses to Answered in the terminal", () => {
    const html = card(approval({ kind: "terminal", status: "denied", by: "terminal", answeredAt: new Date().toISOString() }));
    expect(html).toContain("Answered in the terminal");
  });
});

describe("plan link", () => {
  const card = (a: Approval, extra: object = {}) => renderToStaticMarkup(createElement(ApprovalCard, { approval: a, deviceNames: {}, ...extra }));

  test("a text-less ExitPlanMode card links review the plan above to the plan message", () => {
    const html = card(approval({ tool: "ExitPlanMode", kind: "plan", input: {} }), { planId: "m2" });
    expect(html).toMatch(/<button[^>]*>review the plan above<\/button>/);
    expect(html).toContain(">Approve plan<");
  });

  test("without a plan message, or with plan text, there is no link", () => {
    expect(card(approval({ tool: "ExitPlanMode", kind: "plan", input: {} }))).toContain("Plan ready — review the plan above in the chat");
    const withText = card(approval({ tool: "ExitPlanMode", kind: "plan", input: { plan: "1. ship" } }), { planId: "m2" });
    expect(withText).toContain("1. ship");
    expect(withText).not.toContain("review the plan above</button>");
  });
});

describe("cost of terminal turn ends", () => {
  test("a synthetic turn end (cost 0, duration 0) adds no footer and keeps the running total", () => {
    let v = mergeSnapshot(emptyView(), [{ type: "user", uuid: "u1", text: "hi" }, turnEnd(0.08, 41_000, "u1")]);
    expect(v.footers).toHaveLength(1);
    v = reduceView(v, turnEnd(0, 0));
    expect(v.footers).toHaveLength(1);
    expect(v.chat.costUsd).toBe(0.08);
    expect(v.chat.turn).toBe("idle");
    // The next real turn is priced against the kept total, not against a reset to 0.
    v = reduceView(v, { type: "user", uuid: "u2", text: "again" } as WireEvent);
    v = reduceView(v, turnEnd(0.11, 2000, "u2"));
    expect(v.footers).toHaveLength(2);
    expect(v.footers[1]!.costUsd).toBeCloseTo(0.03);
  });

  test("only zero cost with zero duration counts as synthetic; the reducer keeps the total on any 0", () => {
    expect(isSyntheticTurnEnd({ costUsd: 0, durationMs: 0 })).toBe(true);
    expect(isSyntheticTurnEnd({ costUsd: 0, durationMs: 900 })).toBe(false);
    const s = applyEvent(applyEvent(emptyChat(), turnEnd(0.2, 5, "u1")), turnEnd(0, 0));
    expect(s.costUsd).toBe(0.2);
  });
});

describe("terminal fit", () => {
  test("whole cells of the box, clamped to the host's bounds; null until measurable", () => {
    expect(fitGrid({ width: 800, height: 450 }, { width: 7.8, height: 15 })).toEqual({ cols: 102, rows: 30 });
    expect(fitGrid({ width: 50, height: 20 }, { width: 8, height: 16 })).toEqual(FIT_MIN);
    expect(fitGrid({ width: 1e6, height: 1e6 }, { width: 8, height: 16 })).toEqual(FIT_MAX);
    expect(fitGrid({ width: 0, height: 400 }, { width: 8, height: 16 })).toBeNull();
    expect(fitGrid({ width: 400, height: 400 }, { width: 0, height: 16 })).toBeNull();
  });
});

class FakeSocket implements SocketLike {
  static all: FakeSocket[] = [];
  readyState = 1;
  sent: any[] = [];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  constructor(readonly url: string) { FakeSocket.all.push(this); }
  send(d: string) { this.sent.push(JSON.parse(d)); }
  close() { this.readyState = 3; }
  open() { this.onopen?.({}); }
  recv(frame: object) { this.onmessage?.({ data: JSON.stringify(frame) }); }
  drop(code: number) { this.readyState = 3; this.onclose?.({ code }); }
}

describe("socket terminal frames", () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));
  let timers: (() => void)[];
  const last = () => FakeSocket.all.at(-1)!;
  beforeEach(() => { FakeSocket.all = []; timers = []; });
  const make = async () => {
    const s = new ManagersSocket({ url: "ws://x", createSocket: (u) => new FakeSocket(u), getToken: async () => "t", setTimer: (fn) => timers.push(fn), clearTimer: noop, random: () => 0 });
    await flush();
    last().open();
    last().recv({ type: "ready" });
    return s;
  };

  test("tsub once, again after a reconnect at the last size, and tunsub", async () => {
    const s = await make();
    s.termSubscribe("m1", 100, 30);
    s.termSubscribe("m1", 100, 30);
    expect(s.termSend({ type: "tresize", id: "m1", cols: 120, rows: 40 })).toBe(true);
    expect(last().sent.slice(1)).toEqual([{ type: "tsub", id: "m1", cols: 100, rows: 30 }, { type: "tresize", id: "m1", cols: 120, rows: 40 }]);
    last().drop(1006);
    timers.at(-1)!();
    await flush();
    last().open();
    last().recv({ type: "ready" });
    expect(last().sent.filter((f) => f.type === "tsub")).toEqual([{ type: "tsub", id: "m1", cols: 120, rows: 40 }]);
    s.termSubscribe("m1", 120, 40, true);
    expect(last().sent.filter((f) => f.type === "tsub")).toHaveLength(2);
    s.termUnsubscribe("m1");
    expect(last().sent.at(-1)).toEqual({ type: "tunsub", id: "m1" });
    s.close();
  });

  test("ready.you is stored on the socket, replaced on reconnect, and null when the host sends none", async () => {
    const s = await make();
    expect(s.you).toBeNull();
    last().recv({ type: "ready", you: "dev-phone" });
    expect(s.you).toBe("dev-phone");
    last().recv({ type: "ready", you: "loopback" });
    expect(s.you).toBe("loopback");
    last().recv({ type: "ready" });
    expect(s.you).toBeNull();
    s.close();
  });

  test("keystrokes are dropped, not queued, while the socket is down; terror reaches listeners", async () => {
    const s = await make();
    const got: unknown[] = [];
    s.on("terror", (f) => got.push(f));
    last().recv({ type: "terror", id: "m1", error: "take the keyboard first", status: 409 });
    expect(got).toEqual([{ type: "terror", id: "m1", error: "take the keyboard first", status: 409 }]);
    last().drop(1006);
    expect(s.termSend({ type: "tin", id: "m1", data: bytesToB64("x") })).toBe(false);
    s.close();
  });
});
