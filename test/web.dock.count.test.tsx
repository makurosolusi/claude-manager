import { describe, expect, setSystemTime, test } from "bun:test";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Board, Step } from "../src/board/board.types.ts";
import type { NoteMeta } from "../src/notes/notes.types.ts";
import type { SinceView } from "../src/since/since.types.ts";
import { BrowserBody, browserCount, browserMeta, type BrowserListState } from "../src/web/components/workspace.dock.browser.tsx";
import { beside, cardCount, CountMark, DockCard, StaleNote, type CardCount } from "../src/web/components/workspace.dock.cards.tsx";
import { comingCount, comingMeta, comingOf, ComingView } from "../src/web/components/workspace.dock.coming.tsx";
import { imagesCount } from "../src/web/components/workspace.dock.images.tsx";
import { noteNews, notesCount, notesMeta, NotesView } from "../src/web/components/workspace.dock.notes.tsx";
import { NowBody, nowCard, type RunData } from "../src/web/components/workspace.dock.now.tsx";
import { peopleCount, peopleMeta, TalkRows } from "../src/web/components/workspace.dock.people.tsx";
import { sinceCount, SinceLines, sinceMeta } from "../src/web/components/workspace.dock.since.tsx";
import { telegramCount, unsentText, UnsentView } from "../src/web/components/workspace.dock.telegram.tsx";
import { WorkBody, workCount, workMeta } from "../src/web/components/workspace.dock.work.tsx";
import type { Speaker } from "../src/web/lib/bot.persona.ts";
import type { Conversation } from "../src/web/lib/inbox.conversations.ts";
import type { PeerContact } from "../src/web/lib/peers.client.ts";
import type { Reminder } from "../src/web/lib/reminders.client.ts";

// Every card says beside its title how many its list holds (T-1091). test-only fixtures
const NOW = new Date(2026, 11, 19, 10, 0).getTime();
const ISO = new Date(NOW - 3_600_000).toISOString();
const html = <P,>(c: ComponentType<P>, props: P) => renderToStaticMarkup(createElement(c as ComponentType<object>, props as object));
/** Rows of the list named `label`. */
const rows = (out: string, label: string) => (out.split(`aria-label="${label}"`)[1]?.split("</ul>")[0]?.match(/<li\b/g) ?? []).length;
/** What is seen, and what a screen reader hears after the title. */
const mark = (count?: CardCount) => {
  const out = html(CountMark, { count });
  return out ? [/aria-hidden="true">([^<]*)</.exec(out)![1], /class="sr-only">([^<]*)</.exec(out)![1]] : null;
};
const noop = () => {};

describe("the number beside a card's title", () => {
  test("stands open or closed, beside the title, with what it counts for screen readers", () => {
    for (const collapsed of [true, false]) {
      const out = html(DockCard, { id: "files", title: "Images", count: cardCount(12, "picture", "pictures"), collapsed, onToggle: noop, children: "x" });
      expect(out.split("</summary>")[0]).toMatch(/>Images<\/span><span[^>]*><span aria-hidden="true">12<\/span><span class="sr-only">, 12 pictures</);
    }
  });
  test("nothing at zero, 999+ above 999, and the warning colour only when it waits for him", () => {
    expect(cardCount(0, "picture", "pictures")).toBeUndefined();
    expect(mark(cardCount(1, "picture", "pictures"))).toEqual(["1", ", 1 picture"]);
    expect(mark(cardCount(999, "picture", "pictures"))).toEqual(["999", ", 999 pictures"]);
    expect(mark(cardCount(1000, "picture", "pictures"))).toEqual(["999+", ", more than 999 pictures"]);
    expect(html(CountMark, { count: cardCount(2, "a", "b") })).not.toContain("tone-warning");
    expect(html(CountMark, { count: cardCount(2, "a", "b", { warn: true }) })).toContain("text-tone-warning-fg");
  });
});

describe("each card counts the rows of its list", () => {
  test("Since you left: finished plus stuck, and the words do not say the total again", () => {
    const item = (taskId: number) => ({ taskId, title: `T${taskId}`, project: "app" });
    const view: SinceView = { span: { from: NOW - 7_200_000, to: NOW }, finished: { count: 2, items: [item(1), item(2)] }, stuck: { count: 1, items: [item(3)] }, newNeeds: 0, cost: null };
    const count = sinceCount(view);
    expect(count?.n).toBe(html(SinceLines, { view, now: NOW, onOpen: noop }).match(/<li\b/g)!.length);
    expect(beside(sinceMeta(view), count)).toBe("2 finished · 1 stuck or failed");
    const onlyDone = { ...view, stuck: { count: 0, items: [] } };
    expect(sinceMeta(onlyDone)).toBe("2 finished"); // a tile's fact carries its own number
    expect(beside(sinceMeta(onlyDone), sinceCount(onlyDone))).toBe("finished"); // a block's mark says it
    expect(sinceCount({ ...view, finished: { count: 0, items: [] }, stuck: { count: 0, items: [] } })).toBeUndefined();
    expect(sinceCount(null)).toBeUndefined();
  });
  test("Work: what waits for the team", () => {
    const step = (id: string, state: Step["state"]): Step => ({ id, text: id, state });
    const board: Board = { managerId: "m1", at: ISO, now: [], card: null, debt: [], steps: [step("T-1", "next"), step("T-2", "review"), step("T-3", "blocked"), step("T-4", "doing")] };
    const chips = [...html(WorkBody, { board }).matchAll(/>(?:Stuck|To check|Up next) <span class="tabular-nums">(\d+)</g)].map((m) => Number(m[1]));
    expect(workCount(board)?.n).toBe(chips.reduce((a, b) => a + b, 0));
    expect(workMeta(board)).toBe("3 waiting for the team · 1 in progress");
    expect(beside(workMeta(board), workCount(board))).toBe("waiting for the team · 1 in progress");
    expect(workCount({ ...board, steps: [] })).toBeUndefined();
    expect(workCount(null)).toBeUndefined();
  });
  test("Working now: helpers, commands, the manager and who waits", () => {
    const speaker = { role: "manager", nickname: "Max", title: "Manager", manager: true } as Speaker;
    const bot = (taskId: string) => ({ taskId, name: "coder", nickname: taskId, step: "Editing", since: ISO });
    const run: RunData = { speaker, live: true, mood: "planning", label: "Planning", bots: [bot("a"), bot("b")], shells: [], shellInfos: [] };
    const card = nowCard(run, undefined);
    const body = html(NowBody, { run });
    expect(card.count?.n).toBe(rows(body, "Working now") + 1); // and the manager's own line
    expect(card.meta).toBe("3 working");
    expect(card.warn).toBeFalsy();
    const waits = nowCard({ ...run, waiting: true }, undefined);
    // The number counts who works; who waits is said in words.
    expect([waits.count?.n, waits.warn, waits.meta]).toEqual([2, true, "2 working · 1 waits for you"]);
    expect(nowCard({ ...run, live: false, bots: [] }, undefined).count).toBeUndefined();
  });
  test("Coming up: due plus running; the next thing alone has no number", () => {
    const rem = (id: string, due: string): Reminder => ({ id, text: id, due, scope: "global", author: "owner", status: "open", createdAt: ISO, updatedAt: ISO });
    const c = comingOf([rem("r1", ISO), rem("r2", ISO)], [], () => undefined, NOW);
    const count = comingCount(c);
    expect(count?.n).toBe(rows(html(ComingView, { c, now: NOW, busy: false, onDone: noop, onSnooze: noop, onMoveAll: noop }), "Reminders"));
    expect(comingMeta(c, NOW)).toBe("2 due");
    expect(beside(comingMeta(c, NOW), count)).toBe("due");
    const later = comingOf([rem("r3", new Date(NOW + 3_600_000).toISOString())], [], () => undefined, NOW);
    expect(comingCount(later)).toBeUndefined();
  });
  test("People: talks unread or waiting, and who asks to join", () => {
    const talk = (id: string, over: Partial<Conversation>): Conversation => ({ id: `t:${id}`, kind: "thread", title: id, detail: "", lastAt: NOW, unread: 0, waiting: 0, paused: false, muted: false, group: "friend", people: [], ask: null, desk: null, last: null, ...over });
    const talks = [talk("new", { unread: 5 }), talk("asks", { waiting: 1, ask: "Numbers?" })];
    const count = peopleCount(talks, []);
    expect(count?.n).toBe(rows(html(TalkRows, { talks }), "Conversations"));
    expect(count?.warn).toBe(true);
    expect(peopleMeta(talks, [])).toBe("1 waits for you · 5 unread");
    const pending = { state: "pending", trust: "contact", online: false, blocked: false, name: "Sari" } as PeerContact;
    expect(peopleCount(talks, [pending])?.n).toBe(3);
    expect(peopleMeta([], [pending])).toBe("1 waits for you");
    expect(peopleCount([], [])).toBeUndefined();
  });
  test("Browser: every open one", () => {
    const session = (id: string) => ({ id, url: "https://a.test/", title: id, startedBy: "m1", owner: { managerId: "m1" }, attached: [], createdAt: NOW, state: "open" });
    const here = [session("s1"), session("s2")] as never;
    const state = { list: { sessions: here, seen: [] }, fail: null, okAt: NOW, seenError: null, reload: async () => {}, feed: null, connected: false } as unknown as BrowserListState;
    const count = browserCount(state.list);
    expect(count?.n).toBe(2);
    expect(rows(html(BrowserBody, { state: { ...state, list: { sessions: [], seen: [] } } }), "Browsers")).toBe(0);
    expect(browserMeta(state.list)).toBe("2 open");
    expect(browserCount({ sessions: [], seen: [] })).toBeUndefined();
  });
  test("Results: with files it made, both count", () => {
    const page = { managerId: "m1", n: 2, more: false };
    expect(mark(imagesCount(page, "m1", 3))).toEqual(["5", ", 5 results"]);
    expect(mark(imagesCount(page, "m2", 1))).toEqual(["1", ", 1 result"]);
    expect(mark(imagesCount({ ...page, more: true }, "m1", 1))).toEqual(["3+", ", 3 or more results"]);
  });
  test("Results: every picture of this chat, with a plus while there are older ones", () => {
    const page = { managerId: "m1", n: 24, more: false };
    expect(mark(imagesCount(page, "m1"))).toEqual(["24", ", 24 pictures"]);
    expect(mark(imagesCount({ ...page, more: true }, "m1"))).toEqual(["24+", ", 24 or more pictures"]);
    expect(imagesCount({ ...page, n: 0 }, "m1")).toBeUndefined();
    expect(imagesCount(page, "m2")).toBeUndefined(); // another chat's answer is not this chat's number
    expect(imagesCount(null, "m1")).toBeUndefined();
  });
  test("Notes: the notes the card lists", () => {
    const note = (id: string): NoteMeta => ({ id, title: id, project: "p", created: ISO, updated: ISO, createdBy: "manager:m1", excerpt: "", pinned: false }) as unknown as NoteMeta;
    const items = [note("a"), note("b")];
    const count = notesCount({ items, total: 2 });
    expect(count?.n).toBe(rows(html(NotesView, { items, now: NOW }), "Notes"));
    expect(notesMeta(2, 1, count)).toBe("1 new");
    expect(noteNews(items, () => undefined, NOW, count)).toMatch(/^the last by /);
    expect(mark(notesCount({ items, total: 500 }))![0]).toBe("2+");
    expect(notesCount({ items: [], total: 0 })).toBeUndefined();
  });
  test("a card whose check failed says how old its rows are", () => {
    setSystemTime(new Date(NOW + 5 * 60_000));
    const note = (okAt: number | null) => html(StaleNote, { what: "Telegram", facts: { fail: { offline: false, message: "x" }, okAt }, onRetry: () => {} }).replace(/<[^>]+>/g, "");
    expect(note(NOW)).toBe("Couldn&#x27;t check Telegram. This may be old. 10:00 AM · 5m agoTry again");
    expect(note(null)).toBe("Couldn&#x27;t check Telegram.Try again");
    setSystemTime();
  });
  test("Telegram: messages that could not be sent", () => {
    const msg = (id: number) => ({ id, at: ISO, dir: "out", text: `m${id}`, status: "dropped", media: null, buttons: [] }) as never;
    const failed = [msg(1), msg(2)];
    const count = telegramCount(failed);
    expect(count?.n).toBe(rows(html(UnsentView, { rows: failed }), "Telegram messages that could not be sent"));
    expect(unsentText(2)).toBe("2 messages could not be sent");
    expect(telegramCount([])).toBeUndefined();
  });
});
