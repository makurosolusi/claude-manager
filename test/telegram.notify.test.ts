import { describe, expect, test } from "bun:test";
import type { Approval } from "../src/host/approvals.ts";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import type { Card } from "../src/board/board.types.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import type { CallbackAction } from "../src/telegram/telegram.contracts.ts";
import { cardLabel, createNotifier, inputPreview } from "../src/telegram/telegram.notify.ts";
import type { OutItem, TelegramSettings } from "../src/telegram/telegram.types.ts";

function setup(o: { settings?: Partial<TelegramSettings>; afk?: boolean; watching?: boolean; quiet?: () => boolean } = {}) {
  const sent: OutItem[] = [];
  const issued: { action: CallbackAction; target: string }[] = [];
  let t = 1_000_000;
  const n = createNotifier({
    push: (i) => (sent.push(i), true),
    issue: (action, target) => (issued.push({ action, target }), `n${issued.length}`),
    settings: () => ({ ...TELEGRAM_DEFAULTS, ...o.settings }), afk: () => o.afk ?? false, watching: () => o.watching ?? false,
    nameOf: (id) => `chat-${id}`, inQuiet: () => o.quiet?.() ?? false, now: () => t,
  });
  return { n, sent, issued, advance: (ms: number) => void (t += ms) };
}
const approval = (p: Partial<Approval> = {}): Approval => ({
  id: "ap1", managerId: "m1", requestId: "r", tool: "Bash", kind: "tool", input: { command: "git status" }, createdAt: new Date().toISOString(), expiresAt: null, status: "pending", ...p,
});
const approvalEv = (a: Approval): HostEvent => ({ type: "approval", managerId: a.managerId, approval: a });
const card = (p: Partial<Card> = {}): Card => ({ at: "2026-12-14T10:00:00.000Z", state: "done", done: ["Add login"], debt: [], next: [], open: 0, ...p });

describe("telegram notifications", () => {
  test("a tool approval goes out urgent with Allow once and Deny; never an Always", () => {
    const { n, sent, issued } = setup();
    n.onEvent(approvalEv(approval()));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "approvals", urgent: true, dedupe: "approval:ap1", text: "Approval needed: chat-m1 asks to use Bash.\ngit status" });
    expect(sent[0]!.buttons).toEqual([[{ text: "Allow once", callback_data: "n1" }, { text: "Deny", callback_data: "n2" }]]);
    expect(issued).toEqual([{ action: "approval.allow", target: "ap1" }, { action: "approval.deny", target: "ap1" }]);
  });

  test("a single-choice question offers its options; several questions point to the dashboard", () => {
    const { n, sent, issued } = setup();
    n.onEvent(approvalEv(approval({ kind: "question", tool: "AskUserQuestion", input: { questions: [{ question: "Which DB?", options: [{ label: "Postgres" }, { label: "SQLite" }] }] } })));
    expect(sent[0]).toMatchObject({ kind: "questions", text: "chat-m1 asks: Which DB?" });
    expect(sent[0]!.buttons!.map((r) => r.map((b) => b.text))).toEqual([["Postgres"], ["SQLite"], ["Skip"]]);
    expect(issued.map((i) => i.target)).toEqual(["ap1#0", "ap1#1", "ap1"]);
    n.onEvent(approvalEv(approval({ id: "ap2", kind: "question", input: { questions: [{ question: "a", options: [] }, { question: "b", options: [] }] } })));
    expect(sent[1]!.text).toBe("chat-m1 asks you a question. Answer it in the dashboard.");
  });

  test("a disabled kind sends nothing and issues no button", () => {
    const { n, sent, issued } = setup({ settings: { kinds: ["done"] } });
    n.onEvent(approvalEv(approval()));
    expect(sent).toEqual([]);
    expect(issued).toEqual([]);
    const off = setup({ settings: { enabled: false } });
    off.n.onCard("m1", card());
    expect(off.sent).toEqual([]);
  });

  test("the dashboard watching a manager keeps Telegram quiet unless AFK is on", () => {
    const watched = setup({ watching: true });
    watched.n.onEvent(approvalEv(approval()));
    expect(watched.sent).toEqual([]);
    const away = setup({ watching: true, afk: true });
    away.n.onEvent(approvalEv(approval()));
    expect(away.sent).toHaveLength(1);
  });

  test("done reports carry the verified or unverified label", () => {
    const { n, sent } = setup();
    n.onCard("m1", card());
    n.onCard("m1", card({ at: "2026-12-14T11:00:00.000Z", state: "done-debt", debt: [{ kind: "unverified", text: "Unverified: coder report", ref: "r-1" }] }));
    expect(sent[0]).toMatchObject({ kind: "done", urgent: false, dedupe: "card:m1:2026-12-14T10:00:00.000Z", text: "Done: chat-m1 [verified]\nDone:\n• Add login" });
    expect(sent[1]!.text).toStartWith("Done: chat-m1 [unverified (1)]");
    expect(sent[1]!.text).toContain("Debt:\n• Unverified: coder report");
    expect(cardLabel(card({ debt: [{ kind: "todo", text: "x" }] }))).toBe("verified");
  });

  test("a crashed manager is reported as failed, once per exit", () => {
    const { n, sent } = setup();
    const manager = { exit: { code: 1, signal: null, at: "t1", reason: "crash" } } as ManagerRecord;
    n.onEvent({ type: "status", managerId: "m1", status: "exited", manager });
    n.onEvent({ type: "status", managerId: "m1", status: "exited", manager: { exit: { code: 0, signal: null, at: "t2", reason: "owner" } } as ManagerRecord });
    expect(sent).toEqual([{ kind: "failed", text: "Failed: chat-m1 stopped (crash).", urgent: false, dedupe: "failed:m1:t1" }]);
  });

  test("a manager suspended mid-work, not by the owner, is reported as failed; the owner's suspend is not", () => {
    const { n, sent } = setup();
    const cut = { exit: { code: null, signal: "SIGINT", at: "t3", reason: "budget", problem: "interrupted" } } as ManagerRecord;
    n.onEvent({ type: "status", managerId: "m1", status: "suspended", manager: cut });
    n.onEvent({ type: "status", managerId: "m1", status: "suspended", manager: { exit: { code: 0, signal: null, at: "t4", reason: "owner" } } as ManagerRecord });
    expect(sent).toEqual([{ kind: "failed", text: "Failed: chat-m1 stopped (budget).", urgent: false, dedupe: "failed:m1:t3" }]);
  });

  test("quiet hours hold non-urgent items for one digest; urgent approvals still go out", () => {
    let quiet = true;
    const { n, sent } = setup({ quiet: () => quiet });
    n.tick(() => null);
    n.onCard("m1", card());
    n.onEvent(approvalEv(approval()));
    expect(sent.map((s) => s.kind)).toEqual(["approvals"]);
    quiet = false;
    n.tick(() => null);
    expect(sent[1]).toMatchObject({ kind: "summary", text: "While quiet hours were on:\n• Done: chat-m1 [verified]" });
    n.tick(() => null);
    expect(sent).toHaveLength(2);
  });

  test("periodic summaries go out only while AFK is on", () => {
    const home = setup({ settings: { summaryEveryMin: 30 } });
    home.advance(31 * 60_000);
    home.n.tick(() => "summary");
    expect(home.sent).toEqual([]);
    const away = setup({ settings: { summaryEveryMin: 30 }, afk: true });
    away.n.tick(() => "summary");
    expect(away.sent).toEqual([]);
    away.advance(31 * 60_000);
    away.n.tick(() => "summary");
    expect(away.sent).toEqual([{ kind: "summary", text: "summary", urgent: false }]);
  });

  test("policy requests are announced without buttons (dashboard-only, M11)", () => {
    const { n, sent, issued } = setup();
    n.onEvent({ type: "inbox", count: 1 });
    n.onEvent({ type: "inbox", count: 1 });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.buttons).toBeUndefined();
    expect(issued).toEqual([]);
  });

  test("the input preview picks the command or path and is capped", () => {
    expect(inputPreview({ file_path: "/a/b.ts", content: "x" })).toBe("/a/b.ts");
    expect(inputPreview({ content: "y".repeat(500) }).length).toBe(300);
  });
});
