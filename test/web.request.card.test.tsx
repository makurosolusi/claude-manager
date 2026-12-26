import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { RequestCard } from "../src/board/request.card.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { RequestRow } from "../src/tasks/requests.types.ts";
import { AddedTo, RequestCardView } from "../src/web/components/request.card.tsx";
import { cardLines } from "../src/web/lib/request.card.ts";
import { sentenceOf } from "../src/web/lib/requests.smart.ts";
import { sentenceText } from "../src/web/lib/requests.words.ts";

const NOW = Date.now();
const MIN = 60_000;
const row = (over: Partial<RequestRow> = {}): RequestRow => ({
  key: "T:1", id: 1, managerId: "m1", chatOpen: true, title: "Add a dark mode switch", label: null, state: "working", status: "in_progress",
  askedAt: NOW - 30 * MIN, updatedAt: NOW, movedAt: NOW, closedAt: null, done: 0, total: 1, waiting: 0, unverified: false, checked: false, last: null, ...over,
});
const card = (over: Partial<RequestRow> = {}, rest: Partial<RequestCard> = {}): RequestCard => ({ row: row(over), anchor: "u1", runs: [], running: 0, ...rest });
const lines = (c: RequestCard, over: Partial<Parameters<typeof cardLines>[1]> = {}) => cardLines(c, { now: NOW, hidePaths: false, ...over });
const html = (c: RequestCard, over: Partial<Parameters<typeof RequestCardView>[0]> = {}) =>
  renderToStaticMarkup(createElement(RequestCardView, { card: c, hidePaths: false, now: NOW, onGo: () => {}, ...over }));
const closed = { state: "done", status: "done", closedAt: NOW - 20 * MIN } as const;
const run = { who: "Builder", step: "draw the switch", since: NOW - 12 * MIN };

afterEach(() => setCurrentLang("en"));

describe("a card says each state as Your requests does", () => {
  test("planned waits its turn, in two lines", () => {
    const l = lines(card({ state: "next", status: "todo" }));
    expect(l.body).toBe("Waiting its turn");
    expect([l.more, l.opened, l.foot, l.go, l.proof]).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
  test("a helper on it: name, step, minutes and how many more", () => {
    const l = lines(card({}, { runs: [run], running: 3 }));
    expect([l.body, l.since]).toEqual(["Builder is on: draw the switch", "12 min"]);
    expect(l.more).toBe("+2 more");
    expect(l.state).toBe("Working");
  });
  test("the chat's own turn invents no helper and no time", () => {
    const l = lines(card({ last: { at: NOW, text: "x", tone: "info", say: { key: "started", who: "Builder", what: "old step" } } }));
    expect([l.state, l.body, l.since]).toEqual(["Working", undefined, undefined]);
  });
  test("waiting on him asks the question and offers one quiet link", () => {
    const c = card({ state: "waiting", next: { who: "owner", what: "Which colour?" } });
    expect(lines(c).body).toBe("Waiting for you: Which colour?");
    expect(lines(c).go).toBe("Go to it");
    expect(lines(card({ state: "waiting", step: { id: 2, status: "todo" } })).go).toBe("Answer under Needs you");
    expect(html(c)).toContain(">Go to it</button>");
    expect(html(c, { onGo: undefined })).not.toContain("<button");
  });
  test("stuck, paused and put off use the existing sentences", () => {
    for (const state of ["stuck", "paused", "later", "kept"] as const) {
      const c = card({ state });
      // A sentence that is only the state's word again is left out.
      const sentence = sentenceText(c.row, sentenceOf(c.row, NOW));
      expect(lines(c).body).toBe(lines(c).state === sentence ? undefined : sentence);
      expect(lines(c).go).toBeUndefined();
    }
  });
  test("in review with no manager left it is for him to check, with a link", () => {
    const l = lines(card({ state: "checking", status: "review", yourCheck: true }));
    expect(l.body).toBe("Finished, for you to check");
    expect(l.go).toBe("Go to it");
  });
  test("with a manager, in review or not, it is being checked: info look, no link", () => {
    for (const status of ["in_progress", "review"] as const) {
      const l = lines(card({ state: "checking", status }));
      expect(l).toMatchObject({ state: "Being checked", body: "Finished, the manager is checking it", tone: "info" });
      expect(l.go).toBeUndefined();
    }
  });
  test("done: result, checked or not, time taken, cost and a small picture", () => {
    const proof = { cmProof: 1, task: 1, kind: "picture" as const, caption: "The switch", after: { file: "/tmp/a.png", at: NOW } };
    const c = card({ ...closed, checked: true, result: "The switch is in the header" }, { proof });
    const l = lines(c, { cost: "About $1.20" });
    expect(l).toMatchObject({ state: "Done, checked", body: "The switch is in the header", age: "took 10 min", foot: "About $1.20" });
    expect(lines(card({ ...closed, unverified: true })).state).toBe("Done, not double-checked");
    const out = html(c, { cost: "About $1.20" });
    expect(out).toContain("[&amp;_figure]:[--picture-h:6rem]");
    expect(out).toContain("The switch</figcaption>");
    expect(out).toContain("line-clamp-3");
  });
  test("reopened shows the state now and when it was opened again", () => {
    const at = NOW - MIN;
    const l = lines(card({ state: "next", status: "todo", decision: { act: "reopen", by: "owner", at } }));
    expect(l.body).toBe("Waiting its turn");
    expect(l.opened).toStartWith("Opened again ");
  });
  test("dropped says who dropped it", () => {
    const dropped = { state: "cancelled", status: "cancelled", closedAt: NOW } as const;
    expect(lines(card({ ...dropped, decision: { act: "drop", by: "manager", at: NOW } })).body).toBe("Dropped, by the manager");
    expect(lines(card({ ...dropped, result: "dropped_by_you" })).body).toBe("You dropped it");
  });
  test("restored or unread never says Working and offers nothing that may be gone", () => {
    for (const state of ["working", "waiting", "checking"] as const) {
      const c = card({ state }, { runs: [run], running: 2 });
      const out = html(c, { unreadSince: NOW - MIN });
      expect(out).toContain("Not checked yet · last read ");
      expect(out).not.toContain("Working");
      expect(out).not.toContain("is on:");
      expect(out).not.toContain("<button");
      expect(out).not.toContain("data-motion");
    }
  });
  test("a closed card keeps its result when unread, and says it was not checked again", () => {
    const l = lines(card({ ...closed, result: "Shipped" }), { unreadSince: NOW });
    expect(l.body).toBe("Shipped");
    expect(l.foot).toStartWith("Not checked yet");
  });
  test("Indonesian has its own words", () => {
    setCurrentLang("id");
    expect(lines(card({}, { runs: [run], running: 2 })).more).toBe("+1 lagi");
    expect(lines(card({ state: "waiting" })).go).toBe("Ke sana");
  });
});

test("privacy keeps only the last part of a path in every line", () => {
  const path = "/Users/someone/secret/app.ts";
  const proof = { cmProof: 1, task: 1, kind: "picture" as const, caption: `See ${path}`, after: { file: "/tmp/a.png", at: NOW } };
  const cards = [
    card({ title: `Fix ${path}` }, { runs: [{ ...run, step: `edit ${path}` }], running: 1 }),
    card({ state: "waiting", next: { who: "owner", what: `Keep ${path}?` } }),
    card({ ...closed, result: `Changed ${path}` }, { proof }),
  ];
  for (const c of cards) {
    const out = html(c, { hidePaths: true });
    expect(out).toContain("…/app.ts");
    expect(out).not.toContain("secret");
  }
});

test("the card is a labelled section with no deciding button, edge or live region", () => {
  for (const state of ["waiting", "checking", "stuck", "paused", "done"] as const) {
    const out = html(card({ state, status: "review" }));
    expect(out).toContain('<section data-request-card="true" aria-label="Your request: Add a dark mode switch"');
    expect(out).not.toMatch(/>(Done|Not right yet|Continue|Drop|Put off|Keep|Answer)<\/button>/);
    expect(out).not.toMatch(/\bborder-[lt]-|aria-live|role="status"/);
  }
  expect(html(card(), { details: createElement("i", null, "more detail") })).toContain("<i>more detail</i>");
});

test("a later message only links to the card", () => {
  const out = renderToStaticMarkup(createElement(AddedTo, { name: "Dark mode", onShow: () => {} }));
  expect(out).toContain(">Added to: Dark mode</span></button>");
});
