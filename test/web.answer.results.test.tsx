import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { Card } from "../src/board/board.types.ts";
import type { Approval } from "../src/host/approvals.ts";
import type { ChangeEntry } from "../src/host/shadow.types.ts";
import { CompactTeamStrip } from "../src/web/components/activity.team.compact.tsx";
import { emptyView, reduceView, type ChatView } from "../src/web/components/manager.session.model.tsx";
import { TurnErrorLine } from "../src/web/components/turn.error.line.tsx";
import { ChangesPill } from "../src/web/components/workspace.changes.pill.tsx";
import { ChatThread, type Crew } from "../src/web/components/workspace.chat.tsx";
import { ReplyFooter } from "../src/web/components/workspace.reply.tsx";
import { HostDownCard } from "../src/web/components/workspace.states.tsx";
import { lastStop, placeAnswered, stoppedAsleep } from "../src/web/lib/answer.facts.ts";
import type { ChatMessage, ToolCall } from "../src/web/lib/managers.model.ts";
import { replyEntry, undoReach } from "../src/web/lib/workspace.changes.ts";
import { CLAUDE_SPEAKER } from "../src/web/lib/workspace.persona.ts";

const noop = () => {};
const plain = (h: string) => h.replaceAll("&#x27;", "'").replaceAll("&amp;", "&");
const text = (h: string) => plain(h).replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");
const msg = (id: string, role: ChatMessage["role"], said: string, over: Partial<ChatMessage> = {}): ChatMessage => ({ id, role, text: said, toolIds: [], ...over });
const call = (id: string, name: string, input: unknown, over: Partial<ToolCall> = {}): ToolCall => ({ id, name, input, status: "done", ...over });
const file = (path: string, status: "added" | "modified" | "deleted" = "modified") => ({ path, status, added: 1, removed: 0, binary: false });
const entry = (over: Partial<ChangeEntry> = {}): ChangeEntry => ({ id: "u1", kind: "turn", managerId: "m", turnId: "u1", at: "2026-12-23T10:00:00Z", state: "done", files: [file("a.ts"), file("b.ts"), file("c.ts")], added: 3, removed: 0, ...over });
const card = (over: Partial<Card> = {}): Card => ({ at: "2026-12-23T10:00:00Z", state: "open", done: ["Add login"], debt: [], next: ["Ship it"], open: 3, ...over });
const LONG = "A long answer. ".repeat(200);

function view(messages: ChatMessage[], tools: ToolCall[] = [], over: Partial<ChatView> = {}): ChatView {
  const v = emptyView();
  return { ...v, chat: { ...v.chat, messages, tools: Object.fromEntries(tools.map((t) => [t.id, t])) }, ...over };
}
const thread = (v: ChatView, over: object = {}, crew: Partial<Crew> = {}) => plain(renderToStaticMarkup(
  <ChatThread view={v} earlier={{ items: [], before: null, loading: false, error: null } as never} onLoadEarlier={noop} hasTranscript={false} pending={[]} onDismissPending={noop} running={false} crew={{ speaker: CLAUDE_SPEAKER, ...crew } as Crew} {...over} />));
const talk = (answer = "Short answer.") => [msg("u1", "user", "do it"), msg("a1", "assistant", answer)];

describe("under an answer", () => {
  test("C3: the closing card is one line, opened by a click", () => {
    const h = thread(view(talk()), {}, { card: card() });
    expect(h).toMatch(/<details(?![^>]* open="")[^>]*aria-label="Closing card"/);
    expect(h).toMatch(/<summary[^>]*>(?:(?!<\/summary>).)*Still open: 3/);
  });
  test("C5: a long answer opens with its result and what waits; a short one, or an unknown result, says nothing", () => {
    const debt = [{ kind: "question" as const, text: "waits on you: Bash" }];
    const h = thread(view(talk(LONG)), {}, { card: card({ state: "done-debt", debt, internalDebt: [{ kind: "unreleased", text: "2 unreleased changes" }] }) });
    expect(text(h)).toContain("|Done · 1 decision waits for you|");
    expect(h).not.toContain("unreleased"); // the rest of the debt is the manager's (board.types.ts, internalDebt)
    const openBy = { next: [{ id: "T-1", text: "a" }], check: [{ id: "T-2", text: "b" }], stuck: [] };
    expect(text(thread(view(talk(LONG)), {}, { card: card({ openBy }) }))).toContain("|2 tasks wait for the team|");
    expect(thread(view(talk(LONG)), {}, { card: card({ open: 0, openBy: undefined }) })).not.toContain('aria-label="Result"');
    expect(h.indexOf('aria-label="Result"')).toBeLessThan(h.indexOf("A long answer."));
    expect(thread(view(talk()), {}, { card: card() })).not.toContain('aria-label="Result"');
    expect(thread(view(talk(LONG)))).not.toContain('aria-label="Result"');
  });
  test("C6: the tools beside the cost have names, in a line opened by a click", () => {
    const h = plain(renderToStaticMarkup(<ReplyFooter model="claude-sonnet-4-6" ms={12_000} costUsd={0.04} tools={[{ name: "Read", count: 3 }, { name: "Bash", count: 1 }]} bots={[]} />));
    expect(h).toMatch(/<summary[^>]*>(?:(?!<\/summary>).)*Sonnet 4.6 · 12s · \$0.04/);
    expect(text(h)).toContain("3 file reads · 1 command");
  });
  test("F1: the files an answer changed, View and Undo", () => {
    const h = plain(renderToStaticMarkup(<ChangesPill entry={replyEntry([entry()], "u1")} onOpen={noop} {...{ undo: { root: "r", entries: [entry()], onEntry: noop } }} />));
    expect(text(h)).toContain("3 files changed");
    expect(h).toMatch(/<button[^>]*>View<\/button>/);
    expect(h).toMatch(/<button[^>]*>Undo<\/button>/);
  });
  test("F1: an answer made of several parts is not undone by one press", () => {
    const parts = [entry({ id: "f1", at: "2026-12-23T10:05:00Z" }), entry()];
    const h = plain(renderToStaticMarkup(<ChangesPill entry={replyEntry(parts, "u1")} onOpen={noop} {...{ undo: { root: "r", entries: parts, onEntry: noop } }} />));
    expect(h).not.toMatch(/<button[^>]*>Undo<\/button>/);
    expect(h).toMatch(/<button[^>]*>View<\/button>/);
  });
  test("C25: what Undo reaches, in words", () => {
    const files = ["a", "b", "c", "d"].map((p) => file(p));
    expect(undoReach(entry({ files, kept: { merges: 0, commits: 0, messages: 1 } }))).toBe("Restores 4 files. Does not unsend 1 message.");
    expect(undoReach(entry({ files, kept: { merges: 1, commits: 2, messages: 0 } }))).toBe("Restores 4 files. Does not take back 1 merge, 2 commits.");
  });
  test("C16: a risky result says why, one reason, from facts; otherwise nothing", () => {
    const gone = [entry({ files: [file("a.ts", "deleted"), file("b.ts", "deleted")] })];
    expect(text(thread(view(talk()), {}, { entries: gone }))).toContain("Look at this one: |it deleted 2 files");
    const inside = card({ internalDebt: [{ kind: "skipped", text: "4 skipped tests" }, { kind: "unverified", text: "x", verify: { who: "coder", model: "opus", risk: "high", reasons: [], verified: 0, claims: 1 } }] });
    expect(thread(view(talk()), {}, { card: inside })).not.toContain("Look at this one");
    const ran = (...status: ("done" | "error")[]) => thread(view([msg("u1", "user", "do it"), msg("a1", "assistant", "ok", { toolIds: status.map((_, i) => `t${i}`) })], status.map((s, i) => call(`t${i}`, "Bash", { command: "bun test a.test.ts" }, { status: s, preview: s === "error" ? "Exit code 1\n(fail)" : "ok" }))), {}, { entries: gone });
    expect(text(ran("done", "error"))).toContain("Look at this one: |its last check failed");
    expect(text(ran("error", "done"))).toContain("Look at this one: |it deleted 2 files");
    expect(thread(view(talk()), {}, { card: card(), entries: [entry()] })).not.toContain("Look at this one");
  });
});

describe("S4: what it did for good without asking", () => {
  const did = (commands: string[], over: object = {}, status: ToolCall["status"] = "done") => thread(view([msg("u1", "user", "do it"), msg("a1", "assistant", "ok", { toolIds: commands.map((_, i) => `t${i}`) })],
    commands.map((command, i) => call(`t${i}`, "Bash", { command }, { status }))), over, {});
  test("one line, counted, from the commands; a click opens them", () => {
    const h = did(["rm a.ts && ls", "cd src && rm b.ts", "bun add zod", "git push https://github.com/o/r main"]);
    expect(text(h)).toContain("|Deleted 2 files, installed 1 package, pushed to GitHub|");
    expect(h).toMatch(/<details(?![^>]* open="")[^>]*aria-label="Done without asking"/);
    expect(text(h)).toContain("|cd src && rm b.ts|bun add zod|");
  });
  test("other things that cannot be undone, in words", () => {
    expect(text(did(["git reset --hard HEAD~1"]))).toContain("|Went back to a saved state and threw away what changed since|");
    expect(text(did(["npm publish"]))).toContain("|Published a package for everyone|");
    expect(text(did(["rm -rf dist \"$X\""]))).toContain("|Deleted files or folders|");
  });
  test("quiet for ordinary work, for what the rules do not know, for what failed and for what he allowed himself", () => {
    for (const c of ["ls -la", "bun test a.test.ts", "git commit -m x", "frobnicate --all", "for f in *; do rm $f; done"]) expect([c, did([c]).includes("Done without asking")]).toEqual([c, false]);
    expect(did(["rm a.ts"], {}, "error")).not.toContain("Done without asking");
    const allowed = { id: "p1", tool: "Bash", input: { command: "rm a.ts" }, status: "allowed", createdAt: "2026-12-23T10:00:00Z", answeredAt: "2026-12-23T10:00:01Z", by: "loopback" } as unknown as Approval;
    expect(did(["rm a.ts"], { answered: [allowed] })).not.toContain("Done without asking");
  });
  test("deleted files are said once", () => {
    const h = thread(view([msg("u1", "user", "do it"), msg("a1", "assistant", "ok", { toolIds: ["t1"] })], [call("t1", "Bash", { command: "rm a.ts" })]), {}, { entries: [entry({ files: [file("a.ts", "deleted")] })] });
    expect(h).toContain("Deleted 1 file");
    expect(h).not.toContain("Look at this one");
  });
});

describe("while it works", () => {
  const busy = view([msg("u1", "user", "go"), msg("a1", "assistant", "", { toolIds: ["t1"] })], [call("t1", "Read", { file_path: "a" }, { status: "running" })]);
  test("C23: a running step is the sign; without one the thread says Working once", () => {
    expect(thread(busy, { running: true }, { mood: "planning" })).not.toContain("Working…");
    expect(thread(busy, { running: true }, { mood: "planning" }).match(/animate-spin/g)).toHaveLength(1);
    const quiet = thread(view([msg("u1", "user", "go")]), { running: true }, { mood: "planning" });
    expect(quiet.match(/Working…/g)).toHaveLength(1);
    expect(quiet).not.toContain("animate-pulse");
  });
  test("C23: the chip above the box is for the team, not a second Working", () => {
    const strip = (workers: never[]) => renderToStaticMarkup(<CompactTeamStrip compact="slim" speaker={CLAUDE_SPEAKER} live mood="planning" label="Planning…" workers={workers} pool={[]} entries={[]} onOpenChanges={noop} />);
    expect(strip([])).toBe("");
  });
});

describe("after it ended", () => {
  test("C24: Retry fills the box when the answer had changed files, and sends when it had not", () => {
    expect(thread(view(talk()), { onRetry: noop, onRefill: noop }, { entries: [entry()] })).toContain('aria-label="Ask again: puts your message back in the box"');
    expect(thread(view(talk()), { onRetry: noop, onRefill: noop })).toContain('aria-label="Retry"');
    const wrote = view([msg("u1", "user", "do it"), msg("a1", "assistant", "ok", { toolIds: ["t1"] })], [call("t1", "Edit", {})]);
    expect(thread(wrote, { onRetry: noop, onRefill: noop })).toContain('aria-label="Ask again: puts your message back in the box"');
  });
  test("C26: a turn the owner stopped still says so when the chat is read again; one a rule cut does not blame him", () => {
    const events = (by: string) => [
      { type: "user", uuid: "u1", text: "go" }, { type: "message", msgId: "a1", text: "Half", toolUses: [] },
      { type: "notice", text: "[Request interrupted by user]" },
      { type: "turn_end", subtype: "error", isError: true, costUsd: 0, durationMs: 5, terminalReason: null, userMessageUuid: "u1", cut: { by } },
    ];
    const replay = (by: string) => events(by).reduce((v, e) => reduceView(v, e as never), emptyView());
    expect(thread(replay("owner"))).toContain("You stopped this answer.");
    expect(thread(replay("budget"))).toContain("This answer was stopped.");
    expect(thread(replay("owner"))).not.toContain("Request interrupted");
    const v = replay("owner");
    expect(lastStop(v.chat.messages, v.footers)).toBe("owner");
    expect(lastStop([...v.chat.messages, msg("u2", "user", "next")], v.footers)).toBeNull();
  });
  test("C26: his Stop that also put the chat to sleep is read from its record, once", () => {
    const m = { status: "suspended", exit: { cut: { by: "owner" } } };
    expect(stoppedAsleep(m, [], [{ text: "Half" }])).toBe(true);
    expect(stoppedAsleep(m, [], [{ text: "[Request interrupted by user]" }])).toBe(false);
    expect(stoppedAsleep({ status: "suspended", exit: { cut: { by: "budget" } } }, [], [{ text: "Half" }])).toBe(false);
    expect(stoppedAsleep({ status: "waiting", exit: null }, [], [])).toBe(false);
  });
  test("C26: the same line for a turn read from the transcript, never an owner bubble", () => {
    const h = thread(view([]), { earlier: { items: [{ id: "x", role: "user", ts: null, text: "[Request interrupted by user]", tools: [] }], before: null, loading: false, error: null } });
    expect(h).toContain("This answer was stopped.");
    expect(h).not.toContain("Request interrupted");
  });
  test("C22: an answered approval stands at its step, not under the next answer", () => {
    const input = { command: "git status" };
    const v = view([msg("u1", "user", "one"), msg("a1", "assistant", "First.", { toolIds: ["t1"] }), msg("u2", "user", "two"), msg("a2", "assistant", "Second.")], [call("t1", "Bash", input)]);
    const done: Approval = { id: "p", managerId: "m", requestId: "r", tool: "Bash", kind: "tool", input, createdAt: "2026-12-23T10:00:00Z", expiresAt: null, status: "allowed", by: "loopback" };
    const h = thread(v, { answered: [done] });
    expect(h).toContain("Allowed from this computer");
    expect(h.indexOf("Allowed from this computer")).toBeLessThan(h.indexOf("Second."));
  });
  test("C22: a helper's request goes to the answer being written then, a folded step to its row, and one without a place stays at the end", () => {
    const { chat } = view([msg("u1", "user", "one", { at: 10 }), msg("a1", "assistant", "First.", { at: 20, toolIds: ["t1"] }), msg("a2", "assistant", "", { at: 30, toolIds: ["t2"] }), msg("u2", "user", "two", { at: 40 }), msg("a3", "assistant", "Second.", { at: 50 })],
      [call("t1", "Bash", { command: "ls" }, { startedAt: 20 }), call("t2", "Bash", { command: "ls" }, { startedAt: 30 })]);
    const ask = (id: string, at: number, command: string): Approval => ({ id, managerId: "m", requestId: "r", tool: "Bash", kind: "tool", input: { command }, createdAt: new Date(at).toISOString(), expiresAt: null, status: "allowed" });
    const got = placeAnswered([ask("step", 31, "ls"), ask("helper", 25, "pwd"), ask("before", 5, "id")], chat, new Set(["a2"]));
    expect([...got.at].map(([id, list]) => [id, list.map((a) => a.id)])).toEqual([["a1", ["step", "helper"]]]);
    expect(got.rest.map((a) => a.id)).toEqual(["before"]);
  });
});

describe("plain words for the host's own texts", () => {
  test("S13: a budget stop", () => {
    const h = plain(renderToStaticMarkup(<TurnErrorLine error={{ class: "interrupted", message: "suspended mid-work by the budget guard (runaway); no person rejected it", at: "2026-12-23T10:00:00Z" }} />));
    expect(text(h)).toContain("Stopped: the spending limit was reached");
    expect(h).toMatch(/<details[^>]*>.*suspended mid-work by the budget guard/s);
  });
  test("S16: a host that could not start", () => {
    const h = plain(renderToStaticMarkup(<HostDownCard cause="claude-manager host restart cap reached (5 starts in 60 s; next try after 2026-12-23T05:04:07.381Z). Last cause: exit 1" canStart onStarted={noop} />));
    expect(text(h)).toContain("It could not be started.");
    expect(h).toContain(">Try again</button>");
    expect(h).toMatch(/<details[^>]*>.*restart cap reached/s);
  });
});
