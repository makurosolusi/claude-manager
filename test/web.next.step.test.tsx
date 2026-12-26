// P1 and E15: one line over the message box with the one best step. It opens a place or writes words in the box; it never sends anything.
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { setCurrentLang } from "../src/lang/lang.ts";
import { MANAGERS_BUSY } from "../src/managers/manager.live.ts";
import { ManagersApiError, whyOf } from "../src/web/lib/managers.client.ts";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import type { Step, StepState } from "../src/board/board.types.ts";
import type { NeedItem, NeedKind } from "../src/needs/needs.types.ts";
import { Draft } from "../src/web/components/request.similar.tsx";
import { NextStepLine, StepLine } from "../src/web/components/workspace.next.step.tsx";
import { runningWidgetShown } from "../src/web/lib/dock.running.ts";
import { nextStep, type StepFacts } from "../src/web/lib/next.step.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

// test-only fixtures
const need = (kind: NeedKind, id: string, over: Partial<NeedItem> = {}): NeedItem =>
  ({ key: `${kind}:${id}`, keys: [`${kind}:${id}`], kind, at: 1, managerId: "m1", taskId: null, title: "Which colour?", tone: "warning", canSnooze: true, ...over });
const task = (n: number, state: StepState, text = `Task ${n}`, over: Partial<Step> = {}): Step => ({ id: `T-${n}`, text, state, ...over });
const his = { yourCheck: true } as const;
const facts = (items: NeedItem[], steps: Step[] = [], over: Partial<StepFacts> = {}): StepFacts => ({
  chat: "m1", needsShown: false, live: false, board: { steps }, needs: { fresh: true, view: { at: 1, count: items.length, items, later: 0, partial: [], closed: [] } },
  rows: { chats: [{ id: "m1", cwd: "/p", status: "waiting", exit: null }, { id: "m2", cwd: "/q", status: "waiting", exit: null }], approvals: [], requests: [], taskHref: (id) => `#/t/${id}` }, ...over,
});

describe("which step", () => {
  test("nothing waits and nothing is left: nothing", () => expect(nextStep(facts([]))).toBeNull());
  test("a question of this chat first, then one of another; each opens where it stands", () => {
    const other = need("question", "8", { managerId: "m2", title: "Which size?" });
    expect(nextStep(facts([other, need("question", "7")], [task(1, "next")]))).toMatchObject({ head: "Waits for your answer:", title: "Which colour?", label: "Open", act: { kind: "open", href: "#/workspace?root=%2Fp&chat=m1", jump: { key: "question:7" } } });
    expect(nextStep(facts([other]))).toMatchObject({ title: "Which size?", act: { href: "#/workspace?root=%2Fq&chat=m2" } });
  });
  test("a manager's own question, held like an approval, waits for an answer, not a permission", () => {
    const asked = { id: "a9", managerId: "m2", requestId: "r", tool: "AskUserQuestion", kind: "question" as const, input: { questions: [{ question: "Which colour?", options: [] }] }, createdAt: "", expiresAt: null, status: "pending" as const };
    const f = facts([need("approval", "a9", { managerId: "m2", title: "Which colour?" })]);
    const held = { ...f, rows: { ...f.rows, approvals: [asked] } };
    expect(nextStep(held)).toMatchObject({ head: "Waits for your answer:" });
    setCurrentLang("id");
    try { expect(nextStep(held)).toMatchObject({ head: "Menunggu jawaban Anda:" }); } finally { setCurrentLang("en"); }
  });
  test("a finished wave is offered to look at, never closed from here", () => {
    expect(nextStep(facts([need("finished", "3:9", { managerId: null, title: "3 finished" })]))).toMatchObject({ head: "Finished, for you to look at:", act: { kind: "open", href: "#/managers/needs-you" } });
  });
  test("said beside the chat, over the box or by an old list: the line leaves it alone", () => {
    expect(nextStep(facts([need("question", "7")], [], { needsShown: true }))).toBeNull();
    for (const kind of ["approval", "crash", "budget"] as const) expect(nextStep(facts([need(kind, "a")]))).toBeNull();
    const old = facts([need("question", "7")]);
    expect(nextStep({ ...old, needs: { ...old.needs, fresh: false } })).toBeNull();
  });
  test("while it works only a question of its own counts", () => {
    expect(nextStep(facts([need("question", "8", { managerId: "m2" })], [task(1, "next")], { live: true }))).toBeNull();
    expect(nextStep(facts([need("question", "7")], [], { live: true }))).toMatchObject({ title: "Which colour?" });
  });
  test("then what is left: begun, finished but unchecked, next; the words name tasks by number only", () => {
    const steps = [task(4, "next", "T-4 Fourth"), task(3, "review", undefined, his), task(2, "doing", "T-2 @secret/file Second")];
    expect(nextStep(facts([], steps))).toMatchObject({ head: "Not finished yet:", title: "@secret/file Second", label: "Go on", act: { kind: "write", text: "Go on with what is not finished yet: T-2." } });
    expect(nextStep(facts([], [...steps.slice(0, 2), task(5, "review", undefined, his)]))).toMatchObject({ head: "Finished, not checked yet:", more: 1, act: { text: "Check the work that is finished: T-3, T-5." } });
    expect(nextStep(facts([], steps.slice(0, 1)))).toMatchObject({ head: "Next:", title: "Fourth", act: { text: "Go on with the next task, T-4." } });
  });
  test("case A: finished work its manager checks is no step for him", () => {
    expect(nextStep(facts([], [task(3, "review")]))).toBeNull();
  });
  test("case B: it is skipped, so the line goes on to what is next", () => {
    expect(nextStep(facts([], [task(3, "review"), task(4, "next")]))).toMatchObject({ head: "Next:", act: { text: "Go on with the next task, T-4." } });
  });
  test("case C: finished work that is his to check is offered", () => {
    expect(nextStep(facts([], [task(3, "review", undefined, his), task(5, "review")]))).toMatchObject({ head: "Finished, not checked yet:", more: 0, act: { text: "Check the work that is finished: T-3." } });
  });
  test("case D: begun work is offered as before", () => {
    expect(nextStep(facts([], [task(2, "doing"), task(3, "review")]))).toMatchObject({ head: "Not finished yet:" });
  });
  test("a task parked on him, a stuck one and a done one are no next step", () => {
    expect(nextStep(facts([], [task(1, "next", "x", { parked: true }), task(2, "blocked"), task(3, "done")]))).toBeNull();
  });
  test("never a release or a push, whoever words it", () => {
    for (const t of ["Release 3.32.0", "Push main", "Rilis versi ini", "Publish the page", "Deploy to office"]) {
      expect([t, nextStep(facts([need("question", "7", { title: `${t}?` })], [task(1, "next", t), task(2, "review", t, his)]))]).toEqual([t, null]);
    }
    const push = { id: "a1", managerId: "m2", requestId: "r", tool: "Bash", kind: "tool" as const, input: { command: "git push" }, createdAt: "", expiresAt: null, status: "pending" as const };
    const f = facts([need("approval", "a1", { managerId: "m2", title: "Run a command" })]);
    expect(nextStep({ ...f, rows: { ...f.rows, approvals: [push] } })).toBeNull();
  });
});

test("the needs card counts as in view only docked, on and open", () => {
  expect([runningWidgetShown(true, [], [], "needs"), runningWidgetShown(true, ["needs"], [], "needs"), runningWidgetShown(true, [], ["needs"], "needs"), runningWidgetShown(false, [], [], "needs")]).toEqual([true, false, false, false]);
});

test("the line is text, with one button and a way to wave it away", () => {
  const step = nextStep(facts([], [task(2, "next", "<b>Second</b>"), task(3, "next")]))!;
  const html = renderToStaticMarkup(createElement(StepLine, { step, onWrite: () => {}, onDismiss: () => {} }));
  for (const part of ["&lt;b&gt;Second", " and 1 more", 'aria-label="Next step"', "You send them.", 'aria-label="Dismiss"']) expect(html).toContain(part);
  expect(html.match(/<button/g)).toHaveLength(2);
});

describe("over the box", () => {
  let restore = () => {};
  beforeAll(() => { restore = installTinyDom(); });
  afterAll(async () => { closeManagersSocket(); await Bun.sleep(20); restore(); });
  test("hidden until the box is known to be empty and while he types; the button only writes, and a dismissed step stays away", () => {
    const draft = new Draft();
    const wrote: string[] = [];
    const box = tinyBox();
    const root = createRoot(box);
    const line = (quiet = false) => createElement(NextStepLine, { chat: "m1", draft, board: { steps: [task(2, "next")] }, live: false, overview: false, quiet, onWrite: (t: string) => { wrote.push(t); } });
    flushSync(() => root.render(line()));
    expect(markupOf(box)).toBe("");
    flushSync(() => draft.type(""));
    expect(markupOf(box)).toContain("Task 2");
    flushSync(() => draft.type("hel"));
    expect(markupOf(box)).toBe("");
    flushSync(() => draft.type(" "));
    flushSync(() => root.render(line(true)));
    expect(markupOf(box)).toBe("");
    flushSync(() => root.render(line()));
    press(box, "Go on");
    expect(wrote).toEqual(["Go on with the next task, T-2."]);
    flushSync(() => press(box, ""));
    expect(markupOf(box)).toBe("");
    flushSync(() => root.unmount());
  });
});

describe("in Indonesian", () => {
  afterEach(() => setCurrentLang("en"));
  test("the line says what waits once, with the host's own title in the page's words", () => {
    setCurrentLang("id");
    const crash = need("crash", "1", { managerId: "m2", title: "Stopped by an error", say: { code: "chat-stopped", facts: { exit: null } } });
    expect(nextStep(facts([crash]))).toMatchObject({ head: "Menunggu Anda:", title: "Berhenti karena error" });
    const ask = need("approval", "2", { managerId: "m2", title: "Bash wants your approval", say: { code: "tool-waits", facts: { tool: "Bash" } } });
    expect(nextStep(facts([ask]))).toMatchObject({ head: "", title: "Bash meminta izin Anda" });
    expect(nextStep(facts([], [task(3, "review", undefined, his)]))).toMatchObject({ head: "Selesai, belum dicek:", label: "Cek" });
  });
  test("a start refused at the cap is said by its code, with its number", () => {
    const sent = "manager cap reached (4) and every manager is busy. Wait for one to finish, or stop one";
    const refused = new ManagersApiError("POST", "/api/managers", 409, sent, false, false, MANAGERS_BUSY);
    expect(whyOf(refused)).toBe(sent);
    setCurrentLang("id");
    expect(whyOf(refused)).toBe("Sudah ada 4 chat yang berjalan dan semuanya sibuk. Tunggu satu selesai, atau hentikan satu.");
  });
});
