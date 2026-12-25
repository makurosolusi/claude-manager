import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Journey } from "../src/board/journey.types.ts";
import type { RequestRow, RequestsPage } from "../src/tasks/requests.types.ts";
import { dayCounts, dayName } from "../src/web/components/requests.day.tsx";
import { Asked, bare } from "../src/web/components/requests.details.tsx";
import { JourneyDetails } from "../src/web/components/workspace.journey.details.tsx";
import { RequestsView } from "../src/web/components/workspace.dock.requests.tsx";
import { dayOf, loadOlder, openFromEarlier, patchRequests, readDetail, readPageOne, requestsState, resetRequests, setRequestsMode, takeOlder, takePage } from "../src/web/lib/requests.store.ts";
import { sayText, stateWord } from "../src/web/lib/requests.words.ts";
import { setCurrentLang } from "../src/lang/lang.ts";

const NOW = Date.now();
const DAY = 86_400_000;
const today = dayOf(NOW);
const ago = (days: number) => dayOf(NOW - days * DAY);
const row = (key: string, over: Partial<RequestRow> = {}): RequestRow => ({
  key, id: Number(key.slice(2)), managerId: "m1", chatOpen: true, title: `Request ${key.slice(2)}`, label: null, state: "working", status: null,
  askedAt: NOW, updatedAt: NOW, closedAt: null, done: 0, total: 0, waiting: 0, unverified: false, checked: false, last: null, ...over,
});
const day = (d: string, rows: RequestRow[], talks: RequestsPage["days"][number]["talks"] = []) => ({ day: d, rows, talks });
const view = (over: { readOnly?: boolean } = {}) => renderToStaticMarkup(createElement(RequestsView, { project: "/p", hidePaths: true, readOnly: false, onAsk: () => {}, ...over }));
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();

const realFetch = globalThis.fetch;
beforeEach(() => setRequestsMode("date")); // the list by day; web.requests.smart.view covers Smart
afterEach(() => { resetRequests(); setCurrentLang("en"); globalThis.fetch = realFetch; });

describe("what it says", () => {
  test("an event is worded from its key, else the host's sentence", () => {
    const e = { text: "Builder started: Form", say: { key: "started", who: "Builder", what: "Form" } };
    expect(sayText(e)).toBe("Builder started: Form");
    setCurrentLang("id");
    expect(sayText(e)).toBe("Pembangun mulai: Form");
    expect(sayText({ text: "x", say: { key: "bounced", what: "Form" } })).toBe("Dikembalikan untuk diperbaiki: Form");
    expect(sayText({ text: "Something new", say: { key: "later-key", what: "a" } })).toBe("Something new");
    expect(sayText({ text: "Old host" })).toBe("Old host");
  });
  test("done says checked only when it was", () => {
    expect(stateWord({ state: "done", unverified: false, checked: true })).toBe("done, checked");
    expect(stateWord({ state: "done", unverified: true, checked: false })).toBe("done, not double-checked");
    expect(stateWord({ state: "done", unverified: false, checked: false })).toBe("Done");
    setCurrentLang("id");
    expect(stateWord({ state: "done", unverified: false, checked: false })).toBe("Selesai");
    expect(stateWord({ state: "waiting", unverified: false, checked: false })).toBe("Menunggu Anda");
  });
  test("a day header counts only what is above zero", () => {
    expect(dayCounts([row("T:1", { state: "done" }), row("T:2")])).toEqual(["2 requests", "1 done", "1 running"]);
    expect(dayName(today, NOW)).toBe("Today");
    expect(dayName(ago(1), NOW)).toBe("Yesterday");
    expect(dayName("2026-01-05", NOW)).toContain("Jan");
  });
});

describe("the store", () => {
  const page = (): RequestsPage => ({ days: [day(today, [row("T:1")]), day(ago(1), [row("T:2", { askedAt: NOW - DAY })]), day(ago(3), [row("T:3", { askedAt: NOW - 3 * DAY, state: "done" })])], next: "100" });
  test("today and the newest earlier day open; a refresh keeps what he opened, folded and loaded", () => {
    takePage("/p", page(), today);
    expect(requestsState("/p").opened).toEqual({ [today]: true, [ago(1)]: true, [ago(3)]: false });
    patchRequests("/p", { opened: { ...requestsState("/p").opened, [today]: false }, openRow: `${ago(1)}:T:2` });
    takeOlder("/p", { days: [day(ago(9), [row("T:9", { askedAt: NOW - 9 * DAY })])], next: "50" }, today);
    takePage("/p", page(), today);
    const s = requestsState("/p");
    expect(s.days.map((d) => d.day)).toEqual([today, ago(1), ago(3), ago(9)]);
    expect(s.opened).toEqual({ [today]: false, [ago(1)]: true, [ago(3)]: false, [ago(9)]: false });
    expect([s.openRow, s.next]).toEqual([`${ago(1)}:T:2`, "50"]);
  });
  test("still open from earlier days counts each request once", () => {
    takePage("/p", { ...page(), openEarlier: [row("T:2", { askedAt: NOW - DAY }), row("T:7", { askedAt: NOW - 30 * DAY })] }, today);
    expect(openFromEarlier(requestsState("/p"), today).map((r) => r.key)).toEqual(["T:2", "T:7"]);
    expect(text(view())).toContain("2 still open from earlier days");
  });
});

describe("the list", () => {
  test("rows with state, steps, last event and Ask; no ids, a folded day has no rows", () => {
    takePage("/p", { days: [
      day(today, [row("T:11", { title: "Add login", done: 4, total: 7, last: { at: NOW - 120_000, text: "Done: Form", tone: "success" } })], [{ id: 1, managerId: "m1", at: NOW, text: "What is this?" }]),
      day(ago(1), [row("T:12", { title: "Fix footer" })]), day(ago(5), [row("T:13", { title: "Hidden one" })]),
    ], next: "1" }, today);
    const out = view();
    const seen = text(out);
    for (const s of ["Today", "Add login", "Working 3", "4 of 7", "Being worked on", "Asked 1 min ago","1 question or talk", "What is this?", "Show older"]) expect(seen).toContain(s);
    expect(seen).not.toContain("Hidden one");
    expect(seen).not.toMatch(/T[-:]\d/);
    expect(out).toContain('aria-label="Ask about Add login"');
    expect(out).not.toContain("<button type=\"button\" aria-label=\"Ask about Add login\"><button");
  });
  test("read-only has no Ask; an unfiled message has no details and no Ask", () => {
    takePage("/p", { days: [day(today, [row("T:1")])], next: null }, today);
    expect(view({ readOnly: true })).not.toContain("Ask about");
    resetRequests();
    takePage("/p", { days: [day(today, [row("M:34", { id: null, state: "received", title: "Please look" })])], next: null }, today);
    const out = view();
    expect(text(out)).toContain("Please look Waiting its turn Asked 1 min ago");
    expect(out).not.toContain("Ask about");
    expect(out.match(/aria-expanded/g)).toHaveLength(2); // the search button and the day header only
  });
  test("an open row shows loading right under it, never nothing", () => {
    takePage("/p", { days: [day(today, [row("T:1"), row("T:2")])], next: null }, today);
    patchRequests("/p", { openRow: `${today}:T:1` });
    const seen = text(view());
    expect(seen.indexOf("Loading…")).toBeGreaterThan(seen.indexOf("Request 1"));
    expect(seen.indexOf("Loading…")).toBeLessThan(seen.indexOf("Request 2"));
  });
  test("empty says what will appear, only after a read that worked", async () => {
    expect(text(view())).toBe("Loading…");
    globalThis.fetch = (async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch;
    await expect(readPageOne("/p")).rejects.toThrow();
    expect(text(view())).toBe("Couldn&#x27;t load your requests.");
    takePage("/p", { days: [], next: null }, today);
    expect(text(view())).toBe("No requests yet. What you ask in the chat appears here.");
  });
});

describe("the reads", () => {
  test("page one, the older page and details all carry the page token", async () => {
    const seen: [string, string | null][] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url === "/api/session") return Response.json({ token: "tok" });
      seen.push([url.split("?")[0]!, new Headers(init?.headers).get("X-CM-Token")]);
      return Response.json({ days: [], next: "7" });
    }) as unknown as typeof fetch;
    await readPageOne("/p");
    await loadOlder("/p");
    await readDetail(5);
    expect(seen).toEqual([["/api/tasks/requests", "tok"], ["/api/tasks/requests", "tok"], ["/api/tasks/requests/5", "tok"]]);
  });
});

describe("details", () => {
  const journey: Journey = {
    requestId: 1, title: "Add a login page for every visitor of the site", asked: "Add a login page", askedAt: NOW - DAY, state: "working",
    steps: [{ title: "Plan it", state: "done" }, { title: "Build it", state: "now" }], done: 1, total: 2, eta: null, waiting: [], events: [], updatedAt: NOW,
  };
  test("steps without the title or his words again", () => {
    const out = renderToStaticMarkup(<JourneyDetails j={bare(journey)} name={undefined} hidePaths now={NOW} ask={null} allEvents={false} onToggleAll={() => {}} />);
    expect(text(out)).toContain("Plan it");
    expect(out).not.toContain("Add a login page");
    expect(out).not.toContain("Asked ");
  });
  test("all his messages; a single one equal to the title is not repeated", () => {
    const say = (messages: { managerId: string; at: number; text: string }[]) => text(renderToStaticMarkup(<Asked messages={messages} title="Add login" hidePaths />));
    const m = (t: string) => ({ managerId: "m1", at: NOW, text: t });
    expect(say([m("Add login."), m("with Google")])).toContain("Add login. ");
    expect(say([m("Add login.")])).not.toContain("Add login");
    expect(say([m("Add login.")])).toStartWith("You asked");
  });
});
