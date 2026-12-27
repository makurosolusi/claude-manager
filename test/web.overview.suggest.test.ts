import { describe, expect, test } from "bun:test";
import type { Approval } from "../src/host/approvals.ts";
import type { NeedItem, NeedKind, NeedsView } from "../src/needs/needs.types.ts";
import type { RequestView } from "../src/server/policy.requests.api.ts";
import { acceptAll, finishedIds, needRow, needsNote, type RowInputs } from "../src/web/lib/overview.suggest.ts";
import { chatIsOpen } from "../src/web/lib/needs.jump.ts";

// What each item of the "Needs you" list offers in its row (IMPROVE B5, B6, W3, W4, W30).

// test-only fixtures
const item = (kind: NeedKind, keys: string[], over: Partial<NeedItem> = {}): NeedItem =>
  ({ key: keys[0]!, keys, kind, at: 1, managerId: "m1", taskId: null, title: "Title", tone: "warning", canSnooze: false, ...over });
const q = (id: number, title: string, over: Partial<NeedItem> = {}) => item("question", [`question:${id}`], { title, ...over });
const ap = (id: string, over: Partial<Approval> = {}): Approval =>
  ({ id, managerId: "m1", requestId: id, tool: "Bash", kind: "tool", input: { command: "git push" }, createdAt: "", expiresAt: null, status: "pending", ...over });
const x = (over: Partial<RowInputs> = {}): RowInputs => ({ chats: [{ id: "m1", cwd: "/p", status: "waiting", exit: null }], approvals: [], requests: [], taskHref: (id) => `#/t/${id}`, ...over });
const labels = (i: NeedItem, over: Partial<RowInputs> = {}) => needRow(i, x(over)).buttons.map((b) => `${b.label}${b.best ? "*" : ""}`);

describe("questions", () => {
  test("its options, with the recommended one marked; one it does not list joins them", () => {
    expect(labels(q(1, "Which colour?", { options: ["Blue", "Green"], recommend: "green" }))).toEqual(["Blue", "Green*"]);
    expect(labels(q(1, "Which colour?", { options: ["Blue", "Green"], recommend: "Red" }))).toEqual(["Red*", "Blue", "Green"]);
  });
  test("a yes or no question gets Yes and No, also when it recommends in Indonesian", () => {
    expect(labels(q(1, "Boleh saya mulai sekarang?"))).toEqual(["Yes", "No"]);
    expect(labels(q(1, "Boleh saya mulai sekarang?", { recommend: "ya" }))).toEqual(["Yes*", "No"]);
    expect(labels(q(1, "May I start?", { recommend: "tidak" }))).toEqual(["Yes", "No*"]);
    expect(labels(q(1, "May I start?", { recommend: "after lunch" }))).toEqual(["after lunch*", "Yes", "No"]);
  });
  test("an open question has its answer field at once, one with buttons behind Write", () => {
    expect(needRow(q(7, "Which colour?"), x())).toMatchObject({ buttons: [], field: { id: 7, open: true } });
    expect(needRow(q(7, "Which colour?", { recommend: "Blue" }), x()).field).toEqual({ id: 7, open: true });
    expect(needRow(q(7, "May I start?"), x()).field).toEqual({ id: 7, open: false });
    expect(needRow(q(7, "May I start?"), x()).buttons[0]!.act).toEqual({ kind: "answer", id: 7, answer: "Yes" });
  });
  test("Open jumps to the chat; a task parked without a question is only a link", () => {
    expect(needRow(q(7, "Which?"), x()).link).toEqual({ label: "Open", href: "#/workspace?root=%2Fp&chat=m1", jump: true });
    expect(needRow(item("question", ["task:12"], { taskId: 12 }), x())).toMatchObject({ buttons: [], link: { label: "Open", href: "#/t/T-12" } });
    expect(needRow(item("question", ["task:12"], { taskId: 12 }), x()).field).toBeUndefined();
  });
  test("Central's items open its own page", () => {
    const chats = [{ id: "m1", cwd: "/central", status: "waiting" as const, exit: null, central: true as const }];
    expect(needRow(q(7, "Which?"), x({ chats })).link).toEqual({ label: "Open", href: "#/central?chat=m1", jump: true });
  });
  test("the open chat is the one in the address, not a view over it", () => {
    expect(chatIsOpen("#/workspace?chat=m1", "m1")).toBe(true);
    expect(chatIsOpen("#/central?chat=m1", "m1")).toBe(true);
    for (const [hash, chat] of [["#/workspace?chat=m2", "m1"], ["#/workspace?chat=m1&view=tasks", "m1"], ["#/tasks?chat=m1", "m1"], ["#/workspace", null]] as const) expect(chatIsOpen(hash, chat)).toBe(false);
  });
});

describe("approvals", () => {
  test("shows what it is about; a grouped card answers every key by itself, and nothing offers always", () => {
    const row = needRow(item("approval", ["approval:a", "approval:b"]), x({ approvals: [ap("a"), ap("b"), ap("c")] }));
    expect(row).toMatchObject({ title: "Send commits to the shared repository", details: "git push", warning: "This cannot be undone.", shown: false });
    expect(row.buttons).toEqual([{ label: "Send all 2", twice: true, act: { kind: "approve", ids: ["a", "b"], allow: true } }, { label: "Don't send any", act: { kind: "approve", ids: ["a", "b"], allow: false } }]);
    expect(JSON.stringify(row)).not.toMatch(/always/i);
  });
  test("a command the rules do not know stays neutral, shown, with Allow and Deny; a calm one asks once", () => {
    const of = (command: string) => needRow(item("approval", ["approval:a"]), x({ approvals: [ap("a", { input: { command } })] }));
    expect(of("frobnicate")).toMatchObject({ title: "Run a command", details: "frobnicate", shown: true, buttons: [{ label: "Allow" }, { label: "Deny" }] });
    expect(of("bun install").buttons.map((b) => [b.label, !!b.twice])).toEqual([["Install", false], ["Don't install", false]]);
    expect(of("bun install").warning).toBeUndefined();
  });
  test("one whose details are not read yet, or answered by now, cannot be approved unseen", () => {
    expect(labels(item("approval", ["approval:a"]))).toEqual([]);
    expect(labels(item("approval", ["approval:a"]), { approvals: [ap("a", { status: "allowed" })] })).toEqual([]);
  });
  test("a terminal prompt only opens the terminal, a blocking question brings its form, a plan its text", () => {
    expect(needRow(item("approval", ["approval:a"]), x({ approvals: [ap("a", { kind: "terminal" })] }))).toMatchObject({ buttons: [], link: { label: "Open terminal", href: "#/managers/m1" } });
    const asked = needRow(item("approval", ["approval:a"]), x({ approvals: [ap("a", { kind: "question", input: { questions: [{ question: "Which?", options: [{ label: "A" }] }] } })] }));
    expect(asked).toMatchObject({ buttons: [], ask: { approval: "a", questions: [{ question: "Which?" }] } });
    expect(needRow(item("approval", ["approval:a"]), x({ approvals: [ap("a", { kind: "plan", input: { plan: "1. Do it" } })] }))).toMatchObject({ what: "1. Do it", buttons: [{ label: "Approve plan" }, { label: "Keep planning" }] });
    expect(labels(item("approval", ["approval:a"]), { approvals: [ap("a", { kind: "plan", input: {} })] })).toEqual([]); // its text is only in the chat
  });
  test("a policy request says what changes and how risky it is", () => {
    const r = { id: "p1", status: "pending", reasons: ["why"], changes: [{ row: "coder", capability: "shell", decision: "allow", before: "ask" }] } as unknown as RequestView;
    const row = needRow(item("approval", ["policy:p1"]), x({ requests: [r] }));
    expect(row.what).toBe("coder.shell: ask → allow (high risk)");
    expect(row.buttons.map((b) => b.label)).toEqual(["Approve", "Deny"]);
  });
});

describe("the other kinds", () => {
  test("browser, job, friend, budget and connection lead to their page", () => {
    expect(needRow(item("browser", ["browser:b1:99"]), x()).link).toEqual({ label: "Take over", href: "#/browser?session=b1" });
    for (const [code, label] of [["browser-click", "Answer"], ["browser-ask", "Answer"], ["browser", "Take over"]] as const) {
      expect(needRow(item("browser", ["browser:b1:99"], { say: { code } as never }), x()).link).toEqual({ label, href: "#/browser?session=b1" });
    }
    expect(needRow(item("job", ["job:j1:r9"]), x())).toMatchObject({ buttons: [{ label: "Run again", act: { kind: "run", job: "j1" } }], link: { href: "#/jobs/j1" } });
    expect(needRow(item("friend", ["friend:d1/5"]), x())).toMatchObject({ buttons: [], link: { label: "Open", href: "#/inbox?show=needs" } });
    expect(needRow(item("budget", ["budget:m1:5"], { title: "Paused by budget" }), x()).link!.href).toBe("#/settings/budget");
    expect(needRow(item("budget", ["budget:m1:5"], { title: "No usable connection" }), x()).link!.label).toBe("Open Connections");
  });
  test("Resume only for a chat that is down; one whose turn failed is awake and only opens", () => {
    const crash = item("crash", ["crash:m1:5"]);
    expect(labels(crash)).toEqual([]);
    expect(labels(crash, { chats: [{ id: "m1", cwd: "/p", status: "exited", exit: null }] })).toEqual(["Resume"]);
  });
  test("finished requests: one Close for the card, Show has each by name", () => {
    const row = needRow(item("finished", ["finished:4:11", "finished:9:12", "finished:10:13"], { title: "3 requests look finished", detail: "Pay\nShip\n+1 more" }), x());
    expect(row.buttons).toEqual([{ label: "Close 3", act: { kind: "close", ids: [4, 9, 10] } }]);
    expect(row.tasks).toEqual([{ id: 4, title: "Pay" }, { id: 9, title: "Ship" }]);
    expect(row.unnamed).toBe(1); // the host's card names only the first few
    expect(needRow(item("finished", ["finished:4:11"], { title: "Pay", detail: "quiet for a day" }), x()).tasks).toEqual([{ id: 4, title: "Pay" }]);
  });
});

const view = (items: NeedItem[], over: Partial<NeedsView> = {}): NeedsView => ({ at: new Date(2026, 11, 23, 14, 2).getTime(), count: items.length, items, later: 0, partial: [], closed: [], ...over });

test("yes to all takes the recommendations and plain yes or no, and says how many it leaves", () => {
  const items = [q(1, "Which colour?", { options: ["Blue", "Green"], recommend: "Blue" }), q(2, "May I start?"), q(3, "Which size?", { options: ["S", "L"] }), q(4, "May I test?", { managerId: "m2" }), item("job", ["job:j:r"])];
  expect(acceptAll(view(items))).toEqual({ answers: [{ id: 1, answer: "Blue", question: "Which colour?" }, { id: 2, answer: "yes", question: "May I start?" }, { id: 4, answer: "yes", question: "May I test?" }], left: 1 });
  expect(acceptAll(view(items), "m2").answers.map((a) => a.id)).toEqual([4]);
  expect(acceptAll(view([q(9, "May I push?", { detail: "Your answer does not allow a push." })])).answers[0]!.note).toBe("Your answer does not allow a push."); // the host's word stays under it
  expect(acceptAll(null)).toEqual({ answers: [], left: 0 });
});

test("the ids of the finished requests that wait for his look", () => {
  expect([...finishedIds(view([item("finished", ["finished:4:11", "finished:9:12"]), q(1, "x")]))]).toEqual(["T-4", "T-9"]);
});

test("the note beside the list: nothing when it is whole and fresh, else its age and what is missing", () => {
  const s = (v: NeedsView | null, over = {}) => needsNote({ view: v, count: v?.count ?? 0, error: null, fresh: true, allClear: false, ...over });
  expect(s(view([q(1, "x")]))).toBeNull();
  expect(s(view([], {}), { allClear: true })).toBe("All clear. Nothing waits on you.");
  expect(s(view([q(1, "x")]), { fresh: false })).toBe("This list is as of 14:02.");
  expect(s(view([], { partial: ["job", "friend", "browser"] }), { fresh: false })).toBe("Nothing waited on you as of 14:02. Couldn't check jobs, friends' requests and browsers.");
  expect(s(null)).toBe("Checking what waits on you…");
  expect(s(null, { error: new Error("x") })).toBe("Couldn't check what waits on you.");
});
