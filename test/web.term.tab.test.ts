import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { SwitchAnyway } from "../src/web/components/manager.session.switch.tsx";
import { SessionHeader } from "../src/web/components/manager.session.header.tsx";
import { holderText, TerminalBar } from "../src/web/components/manager.terminal.view.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { handoffWords } from "../src/web/lib/handoff.ts";
import {
  emptyTerm, hasKeyboard, heldByOtherTab, holderBy, INPUT_CHUNK_BYTES, inputChunks, otherTabText, reduceTerm, setMode, shouldResubscribe, type TermInput, type TermState,
} from "../src/web/lib/managers.term.ts";

const { waitBody: HANDOFF_WAIT_BODY, approvals: REASON_APPROVALS, working: REASON_WORKING } = handoffWords();
const run = (...frames: TermInput[]): TermState => frames.reduce(reduceTerm, emptyTerm());
const snapshot = (keyboard: string | null = null): TermInput => ({ type: "pty.snapshot", cols: 100, rows: 30, keyboard });
const noop = () => {};
// test-only per-socket keyboard ids, as the server's `ready.you` sends them
const A = "loopback#aaaa0001";
const B = "loopback#bbbb0002";

describe("keyboard per tab", () => {
  const bar = (state: TermState) => renderToStaticMarkup(createElement(TerminalBar, { state, readOnly: false, deviceNames: {}, onTake: noop, onResume: noop }));
  // Tab A took it; tab B sees A's id as the holder in its snapshot.
  const tabA = run({ type: "you", you: A }, snapshot(), { type: "take", take: true }, { type: "pty.keyboard", holder: A });
  const tabB = run({ type: "you", you: B }, snapshot(A));

  test("only the tab that took it has the keyboard", () => {
    expect(hasKeyboard(tabA)).toBe(true);
    expect(holderText(tabA, {})).toBe("You have the keyboard");
    expect(bar(tabA)).toContain(">Release keyboard<");
    expect(hasKeyboard(tabB)).toBe(false);
    expect(heldByOtherTab(tabB)).toBe(true);
  });

  test("another loopback tab shows Held by this computer (another tab) with Take keyboard", () => {
    expect(holderText(tabB, {})).toBe("Held by this computer (another tab)");
    const html = bar(tabB);
    expect(html).toContain("Held by this computer (another tab)");
    expect(html).toContain(">Take keyboard<");
    expect(html).not.toContain("You have the keyboard");
  });

  test("a different holder is still named, and releasing clears this tab", () => {
    expect(holderText(run({ type: "you", you: A }, snapshot("dev-phone")), { "dev-phone": "Pixel 9" })).toBe("Keyboard: Pixel 9");
    const released = reduceTerm(reduceTerm(tabA, { type: "take", take: false }), { type: "pty.keyboard", holder: null });
    expect(hasKeyboard(released)).toBe(false);
  });

  test("B takes it: A sees it lost the keyboard to another tab", () => {
    const lost = reduceTerm(tabA, { type: "pty.keyboard", holder: B });
    expect(hasKeyboard(lost)).toBe(false);
    expect(heldByOtherTab(lost)).toBe(true);
    expect(holderText(lost, {})).toBe("Held by this computer (another tab)");
    expect(hasKeyboard(reduceTerm(tabB, { type: "pty.keyboard", holder: B }))).toBe(true);
  });
});

describe("other-tab display text", () => {
  const P1 = "dev-phone#11110001";
  const P2 = "dev-phone#22220002";
  const as = (you: string, holder: string): TermState => run({ type: "you", you }, snapshot(holder));

  test("same device: another tab; local: another tab of this computer; different device: its name without the tag", () => {
    expect(heldByOtherTab(as(P1, P2))).toBe(true);
    expect(otherTabText(as(P1, P2))).toBe("Held by this device (another tab)");
    expect(holderText(as(P1, P2), { "dev-phone": "Pixel 9" })).toBe("Held by this device (another tab)");
    expect(otherTabText(as(A, B))).toBe("Held by this computer (another tab)");
    expect(heldByOtherTab(as(P1, "dev-tablet#33330003"))).toBe(false);
    expect(otherTabText(as(P1, A))).toBeNull();
    expect(holderText(as(P1, "dev-tablet#33330003"), { "dev-tablet": "iPad" })).toBe("Keyboard: iPad");
    expect(holderText(as(A, P1), { "dev-phone": "Pixel 9" })).toBe("Keyboard: Pixel 9");
    expect(holderBy(A)).toBe("loopback");
    expect(hasKeyboard(as(P1, P1))).toBe(true);
    expect(heldByOtherTab(as(P1, P1))).toBe(false);
  });
});

describe("chunked input", () => {
  test("a paste over 64 KiB is split into 64 KiB slices in order, nothing lost", () => {
    const paste = Uint8Array.from({ length: 100 * 1024 }, (_, i) => i % 251);
    const chunks = inputChunks(paste);
    expect(chunks.map((c) => c.length)).toEqual([INPUT_CHUNK_BYTES, 36 * 1024]);
    expect([...chunks[0]!, ...chunks[1]!]).toEqual([...paste]);
  });

  test("small input and empty input", () => {
    expect(inputChunks("ls\r").map((c) => new TextDecoder().decode(c))).toEqual(["ls\r"]);
    expect(inputChunks("")).toEqual([]);
    expect(inputChunks(new Uint8Array(INPUT_CHUNK_BYTES)).length).toBe(1);
  });

  test("a multi-byte string is cut by bytes, so every slice stays within the host cap", () => {
    const text = "✓".repeat(30_000); // 90,000 bytes
    expect(inputChunks(text).every((c) => c.length <= INPUT_CHUNK_BYTES)).toBe(true);
  });
});

describe("re-subscribe on status", () => {
  const m = (over: Partial<ManagerRecord> = {}) => ({ mode: "terminal", status: "waiting", ...over }) as Pick<ManagerRecord, "mode" | "status">;
  const ended = run(snapshot(), { type: "pty.exit", reason: "owner" });
  const conflict = run({ type: "terror", error: "manager m1 has no live terminal", status: 409 });

  test("after pty.exit or a 409, a live status frame asks to watch again", () => {
    expect(shouldResubscribe(ended, m())).toBe(true);
    expect(shouldResubscribe(conflict, m({ status: "working" }))).toBe(true);
    expect(shouldResubscribe(ended, m({ status: "needs_you" }))).toBe(true);
  });

  test("not while live, not for a suspended or exited manager, not for chat mode, not after another error", () => {
    expect(shouldResubscribe(run(snapshot()), m())).toBe(false);
    expect(shouldResubscribe(ended, m({ status: "suspended" }))).toBe(false);
    expect(shouldResubscribe(ended, m({ status: "exited" }))).toBe(false);
    expect(shouldResubscribe(ended, m({ mode: "chat" }))).toBe(false);
    expect(shouldResubscribe(run({ type: "terror", error: "busy", status: 400 }), m())).toBe(false);
    // Once re-subscribing, a second status frame must not subscribe again before the snapshot.
    expect(shouldResubscribe(reduceTerm(ended, { type: "resubscribe" }), m())).toBe(false);
  });
});

describe("switch anyway", () => {
  const realFetch = globalThis.fetch;
  let bodies: unknown[];
  beforeEach(() => {
    bodies = [];
    resetSession();
    globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
      if (url !== "/api/session") bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify(url === "/api/session" ? { write: true, token: "tok" } : { id: "m1", mode: "terminal" }), { status: 200 });
    }) as unknown as typeof fetch;
  });
  afterEach(() => { globalThis.fetch = realFetch; resetSession(); });

  test("setMode sends force only when asked", async () => {
    await setMode("m1", "terminal");
    await setMode("m1", "terminal", true);
    expect(bodies).toEqual([{ mode: "terminal" }, { mode: "terminal", force: true }]);
  });

  test("the notice shows the host's message with a Switch anyway button", () => {
    const html = renderToStaticMarkup(createElement(SwitchAnyway, { block: { mode: "terminal", text: "manager is working" }, busy: false, onForce: noop }));
    expect(html).toContain("manager is working");
    expect(html).toMatch(/<button[^>]*>Switch anyway<\/button>/);
    expect(renderToStaticMarkup(createElement(SwitchAnyway, { block: { mode: "chat", text: "x" }, busy: true, onForce: noop }))).toMatch(/<button[^>]*disabled=""[^>]*>Switch anyway/);
  });

  // The ⋯ menu's mode switch is the handoff (handoff.menu.tsx): a working terminal manager asks first, a working chat manager
  // and any manager with an approval open are blocked with the reason, so the old "pending approvals are denied" confirm is gone.
  const header = (status: string, mode: ManagerRecord["mode"]) => renderToStaticMarkup(createElement(SessionHeader, {
    manager: { id: "m1", cwd: "/a/b", mode, status, pinned: false, agent: "manager" } as ManagerRecord,
    costUsd: 0, running: false, readOnly: false, busy: null, onInterrupt: noop, onStop: noop, onPin: noop, onResume: noop, onRename: noop, onForget: noop, onMode: noop,
  }));

  test("the confirm text says a working manager is asked about first", () => {
    expect(header("working", "terminal")).toContain(HANDOFF_WAIT_BODY);
  });

  test("a working chat manager and a manager waiting on an approval are blocked with the reason, not switched", () => {
    expect(header("working", "chat")).toContain(REASON_WORKING);
    expect(header("needs_you", "chat")).toContain(REASON_APPROVALS);
  });
});

describe("one xterm constant", () => {
  test("the terminal hook imports XTERM_URL from the shared server module and defines none of its own", async () => {
    const src = await Bun.file("src/web/components/manager.session.terminal.ts").text();
    expect(src).toContain('import { XTERM_URL } from "../../server/xterm.asset.ts"');
    expect(src).not.toMatch(/const XTERM_URL|\/assets\/xterm\.mjs/);
  });
});

describe("file size", () => {
  test("the session header stays small", async () => {
    expect((await Bun.file("src/web/components/manager.session.header.tsx").text()).split("\n").length).toBeLessThanOrEqual(120);
  });
});
