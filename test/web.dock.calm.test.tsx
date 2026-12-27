import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board, Step } from "../src/board/board.types.ts";
import { NeedRowView, type NeedRowProps } from "../src/web/components/needs.row.tsx";
import { WorkerChip } from "../src/web/components/workspace.activity.tsx";
import { DockCard } from "../src/web/components/workspace.dock.cards.tsx";
import { Headline } from "../src/web/components/workspace.dock.headline.tsx";
import { WorkBody } from "../src/web/components/workspace.dock.work.tsx";
import { jumpToNeed } from "../src/web/lib/needs.jump.ts";
import type { ActiveBot } from "../src/web/lib/workspace.turn.ts";

// Nothing said twice, nothing cut in a narrow Overview (T-1662). test-only fixtures
const step = (id: string, state: Step["state"]): Step => ({ id, text: `T-${id} fix the thing`, state, createdAt: 1 });
const board = (...steps: Step[]) => ({ managerId: "m1", steps, now: [], topics: [] }) as unknown as Board;
const work = (b: Board) => renderToStaticMarkup(createElement(WorkBody, { board: b, onAsk: () => {} }));

test("one state: the heading says it, with no bar and no chip; two states bring them back", () => {
  const one = work(board(step("1", "doing"), step("2", "doing")));
  expect(one).not.toContain("aria-pressed");
  expect(one).not.toContain("h-1 min-w-0");
  const two = work(board(step("1", "doing"), step("3", "blocked")));
  expect(two).toContain("aria-pressed");
});

test("a task row's Ask says its word", () => {
  expect(work(board(step("1", "doing")))).toMatch(/<button[^>]*aria-label="Ask about [^"]*"[^>]*>(<svg.*?<\/svg>)Ask<\/button>/);
});

const row = (questions: object[]) => ({
  item: { key: "question:a1", keys: ["approval:a1"], kind: "question", managerId: "m1", title: "Which one?", at: 0, tone: "warning" },
  title: "Which one?", buttons: [], link: { label: "Open", href: "#/workspace?chat=m1", jump: true },
  ask: { approval: "a1", questions },
}) as unknown as NeedRowProps["row"];
const need = (open: string | undefined, questions: object[] = [{ question: "Which one?", options: [{ label: "Red" }, { label: "Blue" }] }]) =>
  renderToStaticMarkup(createElement(NeedRowView, { row: row(questions), now: 0, readOnly: false, actions: { busy: new Set<string>() } as unknown as NeedRowProps["actions"], requests: [], open }));

test("the open chat's question is compact: its options and the way to its card, no field and no Send", () => {
  const here = need("m1");
  expect(here).toContain(">Red</button>");
  expect(here).toContain(">Show in chat</a>");
  expect(here).not.toContain("<input");
  expect(here).not.toContain("Send answer");
  const elsewhere = need("m2");
  expect(elsewhere).toContain("Send answer");
  expect(elsewhere).not.toContain("Show in chat");
});

test("a question that needs Send has no half answers here, only the way to its card", () => {
  const out = need("m1", [{ question: "Which one?", multiSelect: true, options: [{ label: "Red" }] }]);
  expect(out).toContain(">Show in chat</a>");
  expect(out).not.toContain(">Red</button>");
});

test("going to the question scrolls to its card and puts the focus there", async () => {
  const done: string[] = [];
  const card = { hasAttribute: () => false, tabIndex: 0, focus: () => done.push("focus"), scrollIntoView: () => done.push("scroll"), classList: { add() {}, remove() {} } };
  const g = globalThis as unknown as Record<string, unknown>;
  const names = ["location", "document", "matchMedia"];
  const old = names.map((k) => [k, Object.getOwnPropertyDescriptor(g, k)] as const);
  const fakes = [{ hash: "#/workspace?chat=m1" }, { getElementById: () => card }, () => ({ matches: true })];
  names.forEach((k, i) => Object.defineProperty(g, k, { value: fakes[i], configurable: true, writable: true }));
  try {
    jumpToNeed({ keys: ["approval:a1"], title: "Which one?", managerId: "m1", kind: "approval", taskId: null, at: 0 });
    await Bun.sleep(200);
    expect(done).toEqual(["scroll", "focus"]);
    expect(card.tabIndex).toBe(-1);
  } finally {
    for (const [k, d] of old) { if (d) Object.defineProperty(g, k, d); else delete g[k]; }
  }
});

test("a helper's row lets role and time drop to the next line, with no dot before the time", () => {
  const bot = { taskId: "t1", nickname: "Cody", name: "coder", since: 0, step: "reading", task: "" } as unknown as ActiveBot;
  const out = renderToStaticMarkup(createElement(WorkerChip, { bot, layout: "row" }));
  expect(out).toContain("flex-wrap items-baseline");
  expect(out).not.toMatch(/>· </);
  expect(out).not.toContain("flex-1 truncate font-medium");
});

test("a narrow column gives the grip no room until it is seen", () => {
  const reorder = { over: false, onMove() {}, onDragStart() {}, onDragEnd() {}, onDragOver() {}, onDrop() {} };
  const out = renderToStaticMarkup(createElement(DockCard, { id: "now", title: "Sedang berjalan", collapsed: false, onToggle: () => {}, reorder, menu: "m", children: null }));
  expect(out).toContain("@max-[15rem]:pr-11");
});

test("the headline's icon starts where the title does", () => {
  const out = renderToStaticMarkup(createElement(Headline, { tone: "success", text: "All calm" }));
  expect(out).toMatch(/<p class="-mx-1 [^"]*px-1/);
});
