import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { TurnError } from "../src/host/host.types.ts";
import { systemRows } from "../src/web/components/manager.session.model.tsx";
import { TurnErrorLine } from "../src/web/components/turn.error.line.tsx";
import { SessionHeader } from "../src/web/components/manager.session.header.tsx";
import { errorLine, errorPassed, managerStatus } from "../src/web/lib/managers.status.ts";

// The chat's line for a failed turn: cause, next step, the retry's outcome, and a Details toggle with the raw text to copy.

const AT = "2026-12-15T12:00:00Z"; // test-only
const err = (o: Partial<TurnError> = {}): TurnError => ({ class: "overloaded", message: "Claude's servers were overloaded (529 overloaded_error). The host sends the turn again once", at: AT, next: "retried", retry: null, raw: "result text: API Error: 529 {...}\nclaude child: still running", ...o });

/** A child started after `AT`. */
const conn = { id: null, name: null, fp: null, source: "login" as const, at: "2026-12-15T12:05:00Z" };

describe("TurnErrorLine", () => {
  test("shows the cause and the next step, with a Details toggle holding the raw text and a copy button", () => {
    const html = renderToStaticMarkup(<TurnErrorLine error={err({ next: "owner", retry: { at: "2026-12-15T12:01:00Z", outcome: "failed" }, conn: "deepseek" })} conn="Default" />);
    expect(html).toMatch(/>\d{1,2}:\d{2}(\s?[AP]M)? · Error \(overloaded\): Claude&#x27;s servers were overloaded/); // the time comes first: it is when it failed, not when to send again
    expect(html).toMatch(/retried at \d{1,2}:\d{2}(\s?[AP]M)?, retry failed/);
    expect(html).toContain("(connection deepseek)"); // the one the turn failed on, not the chat's current one
    expect(html).not.toContain("Default");
    expect(html).toContain('role="alert"');
    expect(html).toMatch(/<details[^>]*><summary[^>]*>Details<\/summary>/);
    expect(html).toContain('data-testid="turn-error-raw"');
    expect(html).toContain("API Error: 529");
    expect(html).toContain('aria-label="Copy the error details"');
  });

  test("a failure recorded without its connection names none; one its words already name is not named twice", () => {
    expect(renderToStaticMarkup(<TurnErrorLine error={err()} conn="Default" />)).not.toContain("connection");
    expect(renderToStaticMarkup(<TurnErrorLine error={err({ class: "billing", message: "The balance of deepseek is empty.", conn: "deepseek" })} />)).not.toContain("(connection");
  });

  test("a retry that went through, or an ignorable failure, is a muted status line", () => {
    const ok = renderToStaticMarkup(<TurnErrorLine error={err({ retry: { at: "2026-12-15T12:01:00Z", outcome: "ok" } })} />);
    expect(ok).toContain('role="status"');
    expect(ok).toMatch(/retried at \d{1,2}:\d{2}(\s?[AP]M)?, ok/);
    expect(renderToStaticMarkup(<TurnErrorLine error={err({ class: "interrupted", next: "ignore" })} />)).toContain('role="status"');
  });

  test("a message the app gave up sending is said to be kept, with one button for a new chat", () => {
    const given = err({ class: "context", next: "owner", raw: undefined });
    const html = renderToStaticMarkup(<TurnErrorLine error={given} onNext={() => undefined} />);
    expect(html).toContain("It is kept and goes with your next one.");
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toContain("Go on in a new chat");
    expect(renderToStaticMarkup(<TurnErrorLine error={given} />)).not.toContain("<button");
    // Still being tried: no button yet.
    expect(renderToStaticMarkup(<TurnErrorLine error={err({ class: "context", next: "ignore", raw: undefined })} onNext={() => undefined} />)).not.toContain("<button");
  });

  test("no raw text: no Details; a connection switch keeps its own line", () => {
    expect(renderToStaticMarkup(<TurnErrorLine error={err({ raw: undefined })} />)).not.toContain("<details");
    expect(renderToStaticMarkup(<TurnErrorLine error={err({ retrying: true })} />)).toContain("Switching connection…");
  });
});

test("a chat stopped by an error keeps the line on top; running again it leaves, and the history keeps the restart", () => {
  const lastError = err({ class: "exit", next: "owner" });
  const exit = { code: 70, signal: null, reason: "crash-unsafe" as const, at: AT, stderrTail: "" };
  expect(errorPassed({ lastError, exit, status: "exited" })).toBe(false);
  expect(errorPassed({ lastError, exit: null, status: "waiting", conn })).toBe(true);
  // An answer that broke off on a child that lives on is not over, whatever its class.
  expect(errorPassed({ lastError: err({ class: "stream", next: "owner" }), exit: null, status: "waiting", conn: { ...conn, at: "2026-12-15T11:00:00Z" } })).toBe(false);
  // A failed turn of a child that lives on stays until the next turn runs; a resend keeps its own line.
  expect(errorPassed({ lastError: err({ next: "owner" }), exit: null, status: "waiting" })).toBe(false);
  expect(errorPassed({ lastError: err({ next: "owner" }), exit: null, status: "working" })).toBe(true);
  expect(errorPassed({ lastError: err({ retry: { at: AT, outcome: "running" } }), exit: null, status: "working" })).toBe(false);
  const rows = systemRows({ restarts: [AT], exit: null }, 3, [], Date.parse(AT));
  expect(rows).toEqual([{ key: `restart:${AT}`, text: "Restarted after crash · 1/3", at: AT }]);
});

test("resumed after a crash: the row and the chat header stop saying the turn failed", () => {
  const lastError = err({ class: "exit", next: "owner", message: "Claude Code stopped mid-turn" });
  const m = { id: "m1", cwd: "/w/shop", agent: "manager", mode: "chat" as const, pinned: false, status: "waiting" as const, exit: null, restarts: [], createdAt: AT, lastEventAt: AT, lastTurnOk: false, lastError, conn };
  expect(managerStatus(m, Date.parse(AT)).key).toBe("idle");
  const header = renderToStaticMarkup(<SessionHeader manager={m as never} costUsd={0} running={false} readOnly busy={null} onInterrupt={() => undefined} onStop={() => undefined} onResume={() => undefined} onForget={() => undefined} onPin={() => undefined} onRename={() => undefined} onMode={() => undefined} />);
  expect(header).not.toContain("stopped mid-turn");
});

test("an ignorable failure does not make the manager look stuck", () => {
  const base = { status: "waiting" as const, exit: null, lastEventAt: AT, createdAt: AT, lastTurnOk: false };
  expect(managerStatus({ ...base, lastError: err({ class: "interrupted", next: "ignore" }) }, Date.parse(AT)).key).toBe("idle");
  expect(managerStatus({ ...base, lastError: err({ next: "owner" }) }, Date.parse(AT)).key).toBe("stuck");
  expect(errorLine(err({ next: "owner", retry: { at: AT, outcome: "unknown" } }))).toMatch(/retried at \d{1,2}:\d{2}(\s?[AP]M)?, result unknown$/);
  expect(managerStatus({ ...base, lastError: err({ next: "owner", retry: { at: AT, outcome: "unknown" } }) }, Date.parse(AT)).key).toBe("stuck");
  expect(errorLine(err({ retry: { at: AT, outcome: "running" } }))).toMatch(/retrying \(sent again at \d{1,2}:\d{2}(\s?[AP]M)?\)$/);
});
