import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { Composer } from "../src/web/components/manager.chat.composer.tsx";
import { renderToStaticMarkup } from "react-dom/server";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { ResumeCommandDialog } from "../src/web/components/handoff.menu.tsx";
import { TerminalCard } from "../src/web/components/handoff.card.tsx";
import { SessionMenu } from "../src/web/components/manager.session.menu.tsx";
import { RowMenu } from "../src/web/components/managers.row.menu.tsx";
import { createHandoff, gateFor, handoffWords, resumeCommand, stateOf, switchingPlaceholder, type HandoffState, type Phase } from "../src/web/lib/handoff.ts";
import { ManagersApiError, whyOf } from "../src/web/lib/managers.client.ts";
import type { RowCtl } from "../src/web/lib/managers.row.use.ts";

const { approvals: REASON_APPROVALS, untrusted: REASON_UNTRUSTED, working: REASON_WORKING } = handoffWords();

// test-only fixtures
const ID = "22222222-2222-4222-8222-222222222222";
const rec = (over: Partial<ManagerRecord> = {}): ManagerRow => ({
  id: ID, cwd: "/Users/me/acme/web", projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: false,
  status: "waiting", transcriptPath: null, createdAt: "2026-11-28T10:00:00Z", lastEventAt: null, pid: 1, exit: null, restarts: [], ...over,
});
const noop = () => {};
const idle: HandoffState = { working: false, approvals: false };

describe("handoff gate", () => {
  test("idle: enabled both ways", () => {
    expect(gateFor(idle, "chat")).toEqual({ kind: "ready" });
    expect(gateFor(idle, "terminal")).toEqual({ kind: "ready" });
  });
  test("working: web waits for the turn; the terminal is blocked with the reason", () => {
    const s = { ...idle, working: true };
    expect(gateFor(s, "chat")).toEqual({ kind: "wait" });
    expect(gateFor(s, "terminal")).toEqual({ kind: "blocked", reason: REASON_WORKING });
  });
  test("pending approvals: disabled with the reason, even while working", () => {
    expect(gateFor({ working: true, approvals: true }, "chat")).toEqual({ kind: "blocked", reason: REASON_APPROVALS });
    expect(gateFor({ ...idle, approvals: true }, "terminal")).toEqual({ kind: "blocked", reason: REASON_APPROVALS });
  });
  test("an untrusted folder blocks only the terminal, and only when the host says so", () => {
    expect(gateFor({ ...idle, untrusted: true }, "terminal")).toEqual({ kind: "blocked", reason: "First open this folder in Claude once to trust it" });
    expect(REASON_UNTRUSTED).toBe("First open this folder in Claude once to trust it");
    expect(gateFor({ ...idle, untrusted: true }, "chat")).toEqual({ kind: "ready" });
    expect(gateFor({ ...idle, untrusted: false }, "terminal")).toEqual({ kind: "ready" });
  });
  test("stateOf reads a record: working, workers, needs_you", () => {
    expect(stateOf({ status: "working" })).toEqual({ working: true, approvals: false });
    expect(stateOf({ status: "waiting", workers: 2 }).working).toBe(true);
    expect(stateOf({ status: "needs_you" }).approvals).toBe(true);
    expect(stateOf({ status: "waiting" })).toEqual(idle);
  });
});

describe("wait then switch", () => {
  const setup = (run: () => Promise<unknown> | void = () => {}) => {
    const phases: Phase[] = [];
    const calls: string[] = [];
    const h = createHandoff("chat", () => { calls.push("switch"); return run(); }, (p) => phases.push(p), whyOf);
    return { h, phases, calls };
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));

  test("a refused switch shows the host's reason without the request prefix", async () => {
    const { h, phases } = setup(() => { throw new ManagersApiError("POST", "/api/managers/continue", 409, "This session is still busy in another claude process (ab12)."); });
    h.request(idle);
    await tick();
    expect(phases.at(-1)).toEqual({ name: "error", message: "This session is still busy in another claude process (ab12)." });
  });

  test("idle: switches at once", async () => {
    const { h, phases, calls } = setup();
    h.request(idle);
    await tick();
    expect(calls).toEqual(["switch"]);
    expect(phases.map((p) => p.name)).toEqual(["switching", "idle"]);
  });

  test("mid-turn: waits, switches once when the host's events say the turn ended, never forces", async () => {
    const { h, phases, calls } = setup();
    h.request({ ...idle, working: true });
    expect(h.phase.name).toBe("waiting");
    // the fake host event stream: still working, a worker, then idle (twice: a repeat must not switch again)
    for (const s of [{ ...idle, working: true }, { ...idle, working: true }, { ...idle, approvals: true }]) h.feed(s);
    expect(calls).toEqual([]);
    h.feed(idle);
    h.feed(idle);
    await tick();
    expect(calls).toEqual(["switch"]);
    expect(phases.map((p) => p.name)).toEqual(["waiting", "switching", "idle"]);
  });

  test("cancel while waiting: the later idle event does nothing", async () => {
    const { h, calls } = setup();
    h.request({ ...idle, working: true });
    h.cancel();
    h.feed(idle);
    await tick();
    expect(calls).toEqual([]);
    expect(h.phase.name).toBe("idle");
  });

  test("a second click while switching does not send a second switch", async () => {
    const { h, calls } = setup(() => new Promise((r) => setTimeout(r, 5)));
    h.request(idle);
    h.request(idle);
    await new Promise((r) => setTimeout(r, 15));
    expect(calls).toEqual(["switch"]);
  });

  test("the host's refusal is the error shown", async () => {
    const { h } = setup(() => Promise.reject(new Error("manager is working; switch anyway?")));
    h.request(idle);
    await tick();
    expect(h.phase).toEqual({ name: "error", message: "manager is working; switch anyway?" });
  });

  test("blocked: no switch, the reason is the error", () => {
    const { h, calls } = setup();
    h.request({ ...idle, approvals: true });
    expect(calls).toEqual([]);
    expect(h.phase).toEqual({ name: "error", message: REASON_APPROVALS });
  });
});

describe("Return to terminal", () => {
  test("shows the exact resume command with a Copy button", () => {
    expect(resumeCommand(ID)).toBe(`claude --resume ${ID}`);
    const html = renderToStaticMarkup(createElement(ResumeCommandDialog, { sessionId: ID, open: true, onClose: noop }));
    expect(html).toContain(`claude --resume ${ID}`);
    expect(html).toContain("Copy command");
  });
});

describe("menu entries", () => {
  const session = (m: ManagerRow, busy: string | null = null) => renderToStaticMarkup(createElement(SessionMenu, { manager: m, busy, onRename: noop, onDefault: noop, onForget: noop, onMode: noop }));
  const ctl = { busyId: null } as RowCtl;
  const row = (m: ManagerRow) => renderToStaticMarkup(createElement(RowMenu, { m, status: { key: "idle", label: "Idle", tone: "neutral" } as never, workers: 0, ctl, ask: noop }));
  const enabled = (html: string, label: string) => new RegExp(`<button type="button" role="menuitem"(?![^>]*disabled="")[^>]*>${label}</button>`).test(html);
  const disabledWith = (html: string, label: string, reason: string) => html.includes(reason) && new RegExp(`<button[^>]*disabled=""[^>]*>${label}`).test(html);

  for (const [name, render] of [["chat ⋯ menu", session], ["managers list menu", row]] as const) {
    test(`${name}: idle chat offers Return to terminal, idle terminal offers Continue in web`, () => {
      expect(enabled(render(rec({ mode: "chat" })), "Return to terminal")).toBe(true);
      expect(enabled(render(rec({ mode: "terminal" })), "Continue in web")).toBe(true);
    });
    test(`${name}: working terminal asks to wait; working chat is disabled with the reason`, () => {
      const html = render(rec({ mode: "terminal", status: "working" }));
      expect(enabled(html, "Continue in web")).toBe(true);
      expect(html).toContain("It is working; continue after this turn?");
      expect(disabledWith(render(rec({ mode: "chat", status: "working" })), "Return to terminal", REASON_WORKING)).toBe(true);
    });
    test(`${name}: pending approvals disable both with the reason`, () => {
      expect(disabledWith(render(rec({ mode: "terminal", status: "needs_you" })), "Continue in web", REASON_APPROVALS)).toBe(true);
      expect(disabledWith(render(rec({ mode: "chat", status: "needs_you" })), "Return to terminal", REASON_APPROVALS)).toBe(true);
    });
  }
  test("the chat menu shows Switching… while the host switches", () => {
    expect(session(rec(), "mode")).toMatch(/<button[^>]*disabled=""[^>]*>Switching…/);
  });
});

describe("composer while switching", () => {
  const composer = (switching?: string) => renderToStaticMarkup(createElement(Composer, { onSend: noop, sending: false, switching }));
  test("the placeholder names the target and only a mode switch holds the box", () => {
    expect(switchingPlaceholder("mode", "chat")).toBe("Switching to terminal…");
    expect(switchingPlaceholder("mode", "terminal")).toBe("Switching to web…");
    expect(switchingPlaceholder("recover", "chat")).toBeUndefined();
    expect(switchingPlaceholder(null, "chat")).toBeUndefined();
  });
  test("switching: the box and Send are disabled and say why; otherwise both are live", () => {
    const held = composer("Switching to terminal…");
    expect(held).toMatch(/<textarea[^>]*disabled=""/);
    expect(held).toContain('placeholder="Switching to terminal…"');
    expect(held).toMatch(/<button[^>]*aria-label="Send"[^>]*disabled=""|<button[^>]*disabled=""[^>]*aria-label="Send"/);
    expect(composer()).not.toMatch(/<textarea[^>]*disabled=""/);
  });
  test("a draft is kept: submit is a no-op while switching, so the text is neither sent nor cleared", () => {
    // The box is controlled state changed only by typing or a successful submit; the guard sits before both onSend and the clear.
    const src = readFileSync(new URL("../src/web/components/manager.chat.composer.tsx", import.meta.url), "utf8");
    expect(src).toMatch(/if \(!text\.trim\(\) \|\| tooLong \|\| switching\) return;\n\s+onSend\(text\);\n\s+set\(""\);/);
  });
});

describe("terminal card", () => {
  const card = (session: { status: "busy" | "waiting" | "idle"; workers: number }) => renderToStaticMarkup(createElement(TerminalCard, { sessionId: ID, session, note: "note" }));
  test("idle: Continue in web is enabled", () => {
    const html = card({ status: "idle", workers: 0 });
    expect(html).toContain("Continue in web</button>");
    expect(html).not.toMatch(/<button[^>]*disabled=""/);
  });
  test("working: still enabled, and the click asks to wait", () => {
    const html = card({ status: "busy", workers: 0 });
    expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*>Continue in web/);
    expect(html).toContain("It is working; continue after this turn?");
  });
  test("held by another claude process: offers Copy to a new manager instead of Continue in web, with the reason", () => {
    const html = renderToStaticMarkup(createElement(TerminalCard, { sessionId: ID, session: { status: "idle", workers: 0, continueOptions: ["fork"] }, note: "note" }));
    expect(html).toContain("Copy to a new manager</button>");
    expect(html).not.toContain("Continue in web");
    expect(html).toContain("Another claude process still holds this session.");
  });
  test("waiting for an approval: disabled with the reason as tooltip and text", () => {
    const html = card({ status: "waiting", workers: 0 });
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Continue in web/);
    expect(html).toContain(`title="${REASON_APPROVALS}"`);
  });
});
