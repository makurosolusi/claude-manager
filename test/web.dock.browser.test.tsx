import { beforeAll, describe, expect, test } from "bun:test";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { nowCard, type RunData } from "../src/web/components/workspace.dock.now.tsx";
import { BrowserBody, HerePicture,BrowserPanelView, OwnedRow, SeenRow, browserCard, browserMeta, ownedHead, ownedMeta, requestStop, seenMeta, seenStarterText, splitBrowsers, type BrowserListState } from "../src/web/components/workspace.dock.browser.tsx";
import { BrowserFeed } from "../src/web/lib/use.browser.feed.ts";
import { ManagersApiError, type call } from "../src/web/lib/managers.client.ts";
import type { SeenView } from "../src/server/browser.seen.hub.ts";
import { browserName, startedByText, type BrowserSession } from "../src/web/lib/browser.view.ts";
import { callNameOf } from "../src/web/lib/manager.callname.ts";
import { cardPlace, NO_LIVE_VIEW, SeenTile, watchSeen } from "../src/web/components/browser.seen.tile.tsx";
import { viewStatusLabel } from "../src/web/lib/use.browser.canvas.ts";
import { BrowserCanvas } from "../src/web/components/browser.canvas.lazy.tsx";
import { setCurrentLang } from "../src/lang/lang.ts";

// The live picture's code is downloaded when needed; these tests are about the picture itself.
beforeAll(() => BrowserCanvas.preload());

// test-only fixtures
const seen = (over: Partial<SeenView> = {}): SeenView => ({ id: "b-seen-1", kind: "chrome-debug-port", starter: null, firstSeen: 1000, ...over });
const state = (s: Partial<BrowserListState>): BrowserListState => ({ list: null, fail: null, okAt: null, restored: false, seenError: null, reload: async () => {}, feed: null, connected: false, ...s });
const card = (s: Partial<BrowserListState>, chat = "c1") => renderToStaticMarkup(createElement(BrowserBody, { state: state(s), chat, nameOf: (id: string) => ({ c1: "robin", c2: "parrot" })[id] }));
const panel = (s: Partial<BrowserListState>) => renderToStaticMarkup(createElement(BrowserPanelView, { state: state(s) }));
const owned = (id: string, over: Partial<BrowserSession> = {}) => ({ id, url: "https://example.com", title: `Page ${id}`, startedBy: "agent", owner: { callerId: "c1", agent: "manager", task: "" }, control: "agent", attention: null, headed: false, createdAt: 1, lastAction: "", ...over }) as unknown as BrowserSession;
class FakeSock {
  readyState = 1;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  send() {}
  close() {}
  push(frame: object) { this.onmessage?.({ data: JSON.stringify(frame) }); }
}

describe("Browser widget", () => {
  test("lists every open browser, a waiting one first, then this chat's, then the others, each named for whose it is", () => {
    const list = { sessions: [owned("mine"), owned("theirs", { owner: { callerId: "c2", agent: "manager", task: "" } }), owned("stuck", { owner: { callerId: "c2", agent: "manager", task: "" }, attention: "log in to the bank" })], seen: [seen()] };
    const { here, others } = splitBrowsers(list, "c1");
    expect(here.map((s) => s.id)).toEqual(["stuck", "mine"]);
    expect([others.sessions.map((s) => s.id), others.seen.length]).toEqual([["theirs"], 1]);
    const out = card({ list });
    expect(out).toContain("Waits for you: log in to the bank");
    expect(out.indexOf("Page stuck")).toBeLessThan(out.indexOf("Page mine"));
    expect(out.indexOf("Page mine")).toBeLessThan(out.indexOf("Page theirs"));
    expect(out).toContain(">parrot&#x27;s browser · ");
    expect(out).toContain("Started outside claude-manager");
    expect(out).not.toContain("<details");
    expect(browserMeta(list)).toBe("1 waits for you · 3 open");
    expect(browserMeta({ sessions: [], seen: [seen()] })).toBe("1 open");
    expect(browserMeta({ sessions: [], seen: [] })).toBe("None open");
  });
  test("a held click counts as waiting, is listed first with its question and Watch, and leaves once answered", () => {
    const theirs = { callerId: "c2", agent: "manager", task: "" };
    const gate = { key: "", verb: "click", name: "Log in", at: 1, answer: null };
    const list = { sessions: [owned("mine"), owned("held", { owner: theirs, gate, control: "owner" })], seen: [] };
    expect(splitBrowsers(list, "c1").here.map((s) => s.id)).toEqual(["held", "mine"]);
    expect(browserMeta(list)).toBe("1 waits for you · 1 open");
    const out = card({ list });
    expect(out).toContain("Waits for you: May I click Log in?");
    expect(out).toContain('href="#/browser?session=held"');
    expect(out).toMatch(/aria-label="Answer parrot[^"]*"[^>]*>Answer</);
    setCurrentLang("id");
    expect(card({ list })).toMatch(/aria-label="Jawab [^"]*parrot[^"]*"[^>]*>Jawab</);
    setCurrentLang("en");
    const stuck = card({ list: { sessions: [owned("stuck", { attention: "log in to the bank" })], seen: [] } });
    expect(stuck).toContain(">Watch<");
    expect(stuck).not.toContain(">Answer<");
    const ask = { id: "p1", origin: "http://127.0.0.1:5991", wants: ["camera" as const], at: 1, computer: "mac" };
    setCurrentLang("id");
    const asking = card({ list: { sessions: [owned("cam", { ask, attention: "127.0.0.1:5991 wants to use the camera" })], seen: [] } });
    setCurrentLang("en");
    expect(asking).toContain("127.0.0.1:5991 ingin memakai kamera");
    expect(asking).not.toContain("wants to use");
    const picture = renderToStaticMarkup(createElement(HerePicture, { list: state({ list }), chat: "c1" }));
    expect(picture).toContain("Waits for you: May I click Log in?");
    setCurrentLang("id");
    expect(card({ list })).toContain("Boleh saya klik Log in?");
    setCurrentLang("en");
    expect(card({ list: { sessions: [owned("held", { gate: null })], seen: [] } })).not.toContain("Waits for you");
  });
  test("Working now gets one picture, of this chat's browser; none when it has no browser", () => {
    const picture = (sessions: BrowserSession[]) => renderToStaticMarkup(createElement(HerePicture, { list: state({ list: { sessions, seen: [seen()] } }), chat: "c1" }));
    const theirs = owned("theirs", { owner: { callerId: "c2", agent: "manager", task: "" } });
    const out = picture([theirs, owned("a"), owned("b")]);
    expect(out).toContain('href="#/browser?session=a"');
    expect(out).toContain("Page a · example.com");
    expect(out).not.toContain("Page b");
    expect(out).not.toContain("Page theirs");
    expect(picture([theirs])).toBe("");
    expect(renderToStaticMarkup(createElement(HerePicture, { list: state({}), chat: "c1" }))).toBe("");
    const run = { speaker: { role: "manager", nickname: "Max", title: "Manager", manager: true }, live: false, mood: "waiting", label: "", bots: [], shells: [], shellInfos: [] } as unknown as RunData;
    expect(renderToStaticMarkup(createElement(Fragment, null, nowCard(run, undefined, [], "picture here").body))).toContain("picture here");
  });
  test("the card shows when only other chats' or detected browsers are open", () => {
    const theirs = owned("theirs", { owner: { callerId: "c2", agent: "manager", task: "" } });
    for (const list of [{ sessions: [theirs], seen: [] }, { sessions: [], seen: [seen()] }]) {
      const view = browserCard(state({ list }), "c1", () => undefined, false);
      expect([view.facts.content, view.count?.n]).toEqual([true, 1]);
    }
    expect(browserCard(state({ list: { sessions: [], seen: [] } }), "c1", () => undefined, false).facts.content).toBe(false);
  });
  test("two browsers of one manager have different names beside Stop, with the name people call it by", () => {
    const out = card({ list: { sessions: [owned("a"), owned("b")], seen: [] } });
    expect(out).toContain('aria-label="Stop robin&#x27;s browser (Page a · example.com)"');
    expect(out).toContain('aria-label="Stop robin&#x27;s browser (Page b · example.com)"');
    expect(out).toContain(">robin&#x27;s browser · ");
  });
  test("a detected browser with no starter says it started outside claude-manager, has Take over disabled and a Stop button", () => {
    const out = renderToStaticMarkup(createElement(SeenRow, { seen: seen(), now: 61_000, onStopped: () => {} }));
    expect(seenStarterText(seen())).toBe("outside claude-manager");
    expect(out).toContain("Started outside claude-manager");
    expect(out).toContain("Not started here, so it is never closed automatically.");
    expect(out).not.toContain("Unknown");
    expect(out).not.toContain(">Detected<");
    const name = "detected browser \\(outside claude-manager\\)";
    expect(out).toMatch(new RegExp(`<button[^>]*disabled[^>]*aria-label="Take over ${name}"|<button[^>]*aria-label="Take over ${name}"[^>]*disabled`));
    expect(out).toContain('aria-label="Stop detected browser (outside claude-manager)"');
    expect(out).toContain("max-sm:after:absolute");
  });
  test("a detected browser with a 200-character folder keeps its text rows bounded", () => {
    const long = "d".repeat(200);
    const out = renderToStaticMarkup(createElement(SeenRow, { seen: seen({ starter: { agentType: "claude", cwd: `/work/${long}` } }), now: 61_000, onStopped: () => {} }));
    expect(out).toMatch(/<p class="line-clamp-3 min-w-0 break-words text-muted-foreground tabular-nums" title="Started by claude · d+ · seen 1:00\. Not started here, so it is never closed automatically\.">Started by claude · d+ · seen 1:00</);
  });
  test("a detected row matches the compact layout: bounded page-shaped thumbnail, two text lines, Take over and a Stop icon in one row", () => {
    expect(seenMeta(seen(), 61_000)).toBe("Started outside claude-manager · seen 1:00");
    const out = renderToStaticMarkup(createElement(SeenRow, { seen: seen(), now: 61_000, onStopped: () => {} }));
    expect(out).toContain('<li class="@container/brow min-w-0 p-2"><div class="flex min-w-0 gap-2 @max-[22.5rem]/brow:flex-col">');
    expect(out).toMatch(/style="aspect-ratio:16 \/ 10" class="[^"]*max-h-40 w-32[^"]*self-start[^"]*@max-\[22.5rem\]\/brow:max-h-\[140px\] @max-\[22.5rem\]\/brow:w-full"><div class="relative size-full">/);
    expect(out).toContain(">Browser</span>");
    expect(out).toMatch(/<div class="mt-1 flex min-w-0 items-center gap-1.5 [^"]*"><button[^>]*data-size="xs"[^>]*disabled[^>]*>Take over<\/button><button[^>]*data-size="icon-xs"[^>]*title="Stop" aria-label="Stop detected browser \(outside claude-manager\)"/);
    expect(out).toContain("lucide-square");
    expect(out).not.toContain("Seen for");
  });
  test("a known starter shows its agent and folder", () => {
    expect(seenStarterText(seen({ starter: { agentType: "claude", cwd: "/work/site" } }))).toBe("claude · site");
  });
  test("Stop: a 409 refusal shows the server's reason; success answers null; the DELETE goes to the id", async () => {
    const calls: string[] = [];
    const refuse = (async (m: string, p: string) => { calls.push(`${m} ${p}`); throw new ManagersApiError(m, p, 409, "refused: the process is not the browser we recorded"); }) as unknown as typeof call;
    const out = await requestStop("b-seen-1", "detected browser (Unknown)", refuse);
    expect(calls).toEqual(["DELETE /api/browser/sessions/b-seen-1"]);
    expect(out).toBe("Couldn't stop detected browser (Unknown). Refused: the process is not the browser we recorded. Try again.");
    expect(await requestStop("b-1", "x", (async () => ({})) as unknown as typeof call)).toBeNull();
  });
  test("the feed hands detected browsers and the scan error from a bevent to the widget", async () => {
    const sock = new FakeSock();
    const feed = new BrowserFeed({ url: "ws://test/ws", createSocket: () => sock as never, getToken: async () => "tok" });
    await Promise.resolve();
    const got: unknown[] = [];
    feed.on("seen", (p) => got.push(p));
    sock.push({ type: "bevent", sessions: [], seen: [seen()], seenError: "ps failed", cap: 4 });
    sock.push({ type: "bevent", sessions: [], seen: [] });
    sock.push({ type: "bevent", sessions: [] });
    expect(got).toEqual([{ seen: [seen()], error: "ps failed", cap: 4 }, { seen: [], error: null, cap: null }]);
    feed.close();
  });
  test("a scan error shows quietly, not as an alert", () => {
    const out = panel({ list: { sessions: [], seen: [] }, seenError: "detected browsers: ps failed" });
    expect(out).toContain("Detected browsers may be out of date. detected browsers: ps failed");
    expect(out).not.toContain('role="alert"');
  });
  test("the large view: loading, empty, error with Try again, and detected rows without a thumbnail", () => {
    expect(panel({})).toContain('aria-busy="true"');
    expect(panel({})).toContain("Loading browsers");
    const empty = panel({ list: { sessions: [], seen: [] } });
    expect(empty).toContain(">No browsers open<");
    expect(empty).toContain("When an agent opens one, it shows here.");
    const fail = { offline: false, message: "boom" };
    expect(panel({ fail })).toContain('role="alert"');
    expect(panel({ fail })).toContain("Try again</button>");
    expect(card({ fail })).toContain("Couldn&#x27;t check the browsers.");
    expect(card({ fail: { offline: true, message: "" } })).not.toContain('role="alert"'); // the column says it once
    const rows = panel({ list: { sessions: [], seen: [seen(), seen({ id: "b-seen-2", kind: "chrome-debug-pipe" })] } });
    expect(rows.match(/title="[^"]*\. Not started here, so it is never closed automatically\."/g)?.length).toBe(2); // once per row, on hover
    expect(rows.match(/aria-label="Live view of the page"/g)?.length).toBe(1); // only the one with a port
    expect(rows).not.toContain("Show more");
  });
  test("the card shows 5 browsers a page with Previous and Next, the large view 20 then Show more", () => {
    const out = card({ list: { sessions: Array.from({ length: 8 }, (_, i) => owned(`o${i}`)), seen: [] } });
    expect(out.match(/aria-label="Watch /g)?.length).toBe(5);
    expect(out).toContain("1–5 of 8"); // the pager every other list has
    expect(out).toMatch(/<button[^>]*aria-disabled="true"[^>]*title="Previous page"/);
    expect(out).toContain('title="Next page"');
    expect(out).not.toContain("Show more");
    expect(card({ list: { sessions: [owned("a")], seen: [] } })).not.toContain("Next page");
    const large = panel({ list: { sessions: [], seen: Array.from({ length: 22 }, (_, i) => seen({ id: `b-${i}`, kind: "chrome-debug-pipe" })) } });
    expect(large.match(/aria-label="Take over detected/g)?.length).toBe(20);
    expect(large).toContain("Show more (2 left)");
  });
  test("a browser we started is a globe, moving only while its agent is at work", () => {
    const s = { id: "o1", url: "https://example.com", title: "Shop", startedBy: "owner", owner: {}, createdAt: 1 } as unknown as BrowserSession;
    const row = (session: BrowserSession) => renderToStaticMarkup(createElement(OwnedRow, { session, feed: null, connected: false, now: 2000, onStopped: () => {} }));
    const still = row(s);
    expect(still).toContain("lucide-globe");
    expect(still).not.toContain("data-act");
    expect(still).toContain('<span class="sr-only">Open</span>');
    expect(row({ ...s, signals: { lastStepAt: 1500 } } as unknown as BrowserSession)).toContain('data-act="web"');
  });
  test("an agent's browser row: two short text lines, one row of actions (Watch, Take over, Stop icon), a menu when narrow", () => {
    const s = { id: "o2", url: "http://127.0.0.1:5981/login", title: "claude-manager", startedBy: "agent", owner: { agent: "manager", task: "QC batch 7" }, lastAction: "eval", createdAt: 0 } as unknown as BrowserSession;
    expect(ownedHead(s)).toBe("claude-manager · This computer (port 5981)");
    expect(ownedHead({ title: "", url: "https://example.com/pay" })).toBe("example.com/pay");
    const nick = callNameOf({ agent: "manager" });
    expect(nick).not.toBe("manager");
    expect(ownedMeta(s, 604_000)).toBe(`${nick}'s browser · QC batch 7 · 10:04 open`);
    expect(ownedMeta(s, 604_000, "robin")).toBe("robin's browser · QC batch 7 · 10:04 open");
    expect(ownedMeta({ ...s, startedBy: "owner" }, 61_000)).toBe("Your browser · 1:01 open");
    expect(ownedMeta({ ...s, startedBy: "owner", attached: { callerId: null, agent: "coder" } }, null)).toBe(`Your browser · ${callNameOf({ agent: "coder" })} attached`);
    expect(browserName(s)).toBe(`${nick}'s browser`);
    expect(startedByText({ ...s, attached: { callerId: null, agent: "coder" } })).toBe(`Started by ${nick} · ${callNameOf({ agent: "coder" })} attached`);
    const out = renderToStaticMarkup(createElement(OwnedRow, { session: s, feed: null, connected: false, now: 604_000, onStopped: () => {} }));
    expect(out).toContain(">claude-manager · This computer (port 5981)<");
    expect(out).toContain(`>${nick}&#x27;s browser · QC batch 7 · 10:04 open<`);
    expect(out).toContain(">Last: Ran a script<");
    expect(out).not.toContain("Open for");
    expect(out).not.toContain("Started by");
    // Watch is the one main button; Take over quiet; Stop an icon with its name; small, with a 44 px area on touch.
    expect(out).toMatch(/<a href="#\/browser\?session=o2" aria-label="Watch [^"]+" class="[^"]*bg-primary[^"]*h-6[^"]*pointer-coarse:after:absolute/);
    expect(out).toMatch(/<button[^>]*data-variant="ghost" data-size="xs"[^>]*aria-label="Take over /);
    expect(out).toMatch(/<button[^>]*data-variant="ghost" data-size="icon-xs" class="[^"]*hover:text-tone-danger-fg[^"]*pointer-coarse:after:absolute[^"]*" title="Stop" aria-label="Stop [^"]+">/);
    expect(out).toContain("lucide-square");
    // Narrow text column: Take over and Stop hide, the "More actions" menu shows with both.
    expect(out).toContain("@max-[13rem]/act:hidden");
    expect(out).toMatch(/hidden @max-\[13rem\]\/act:inline-flex"><button[^>]*aria-label="More actions for /);
    expect(out).toMatch(/role="menuitem"[^>]*>Take over<\/button><button[^>]*role="menuitem"[^>]*>Stop<\/button>/);
    // Thumbnail: page-shaped, height-capped, beside the text; stacked full width below 22.5rem.
    expect(out).toMatch(/style="aspect-ratio:16 \/ 10" class="[^"]*max-h-40 w-32[^"]*self-start[^"]*@max-\[22.5rem\]\/brow:max-h-\[140px\] @max-\[22.5rem\]\/brow:w-full/);
    expect(out).toContain("@max-[22.5rem]/brow:flex-col");
  });
  test("a detected browser with a debugging port gets a read-only live picture; one without says why in a sentence", () => {
    const live = renderToStaticMarkup(createElement(SeenRow, { seen: seen(), now: 61_000, onStopped: () => {} }));
    expect(live).toContain('aria-label="Live view of the page"');
    expect(live).not.toContain(NO_LIVE_VIEW);
    for (const kind of ["chrome-debug-pipe", "firefox-juggler", "webkit-inspector"] as const) {
      const out = renderToStaticMarkup(createElement(SeenRow, { seen: seen({ kind }), now: 61_000, onStopped: () => {} }));
      expect(out).toContain("This browser runs without a way to watch it, so only its details can be shown.");
      expect(out).not.toContain("debugging port");
      expect(out).toContain('aria-label="Stop detected browser');
      expect(out).not.toContain("Live view of");
      expect(out).not.toContain(">Detected<");
    }
  });
  test("the small picture of our own and of a detected browser is a button that enlarges it", () => {
    const own = renderToStaticMarkup(createElement(OwnedRow, { session: owned("a"), feed: null, connected: false, now: 2000, onStopped: () => {} }));
    const detected = renderToStaticMarkup(createElement(SeenRow, { seen: seen(), now: 61_000, onStopped: () => {} }));
    const tile = renderToStaticMarkup(createElement(SeenTile, { seen: seen(), feed: null, connected: true, now: 61_000 }));
    expect(own).toContain('aria-label="Enlarge example.com" title="Click to enlarge"');
    for (const out of [detected, tile]) expect(out).toContain('aria-label="Enlarge the page" title="Click to enlarge"');
    for (const out of [own, detected, tile]) expect(out).not.toContain("<dialog");
    expect(own).toMatch(/lucide-square[^"]*size-3 fill-current/); // Stop is filled: an outlined square reads as a checkbox
  });
  test("a view that ended leaves a sentence, not an empty box", () => {
    const feed = { state: () => ({ tabs: [], url: "", stream: "ended" }), on: () => () => {} } as unknown as BrowserFeed;
    const row = renderToStaticMarkup(createElement(SeenRow, { seen: seen(), feed, now: 61_000, onStopped: () => {} }));
    const tile = renderToStaticMarkup(createElement(SeenTile, { seen: seen(), feed, connected: true, now: 61_000 }));
    for (const out of [row, tile]) {
      expect(out.split("This browser can&#x27;t be watched right now, so only its details are shown.").length).toBe(out === row ? 3 : 2); // the row's second copy is inside the hidden box
      expect(out).toContain('class="hidden"');
      expect(out).not.toContain("max-h-40"); // neither the row's thumbnail box
      expect(out).not.toContain("aspect-video"); // nor the tile's
      expect(out).not.toContain("Waiting for the page");
    }
    // Stop stays when there is no picture; Take over (which needs one) goes.
    expect(row).toContain('aria-label="Stop detected browser');
    expect(row).not.toContain(">Take over<");
  });
  test("cards name the program and the test copy, and without canStop say where to close instead of a Stop button", () => {
    const b = seen({ starter: { agentType: null, cwd: null }, program: "Chrome", copy: "cm", canStop: false });
    const row = renderToStaticMarkup(createElement(SeenRow, { seen: b, now: 61_000, onStopped: () => {} }));
    const tile = renderToStaticMarkup(createElement(SeenTile, { seen: b, feed: null, connected: true, now: 61_000 }));
    for (const out of [row, tile]) {
      expect(out).toContain(">Chrome<");
      expect(out).toContain("Opened by a test copy of claude-manager (cm)");
      expect(out).toContain(out === row ? "It can only be closed where it was opened." : "Close it where it was opened.");
      expect(out).not.toContain('aria-label="Stop ');
    }
    expect(seenMeta(b, 61_000)).toBe("Opened by a test copy of claude-manager (cm) · seen 1:00");
    expect(seenMeta({ ...b, starter: { agentType: "claude", cwd: "/work/site" } }, 61_000)).toBe("Started by claude · site · seen 1:00");
    const can = renderToStaticMarkup(createElement(SeenRow, { seen: { ...b, canStop: true }, now: 61_000, onStopped: () => {} }));
    expect(can).toContain('aria-label="Stop detected browser');
    expect(can).not.toContain("It can only be closed");
    // A row from an older server has none of the new fields.
    const old = renderToStaticMarkup(createElement(SeenRow, { seen: seen(), now: 61_000, onStopped: () => {} }));
    expect(old).toContain(">Browser<");
    expect(old).toContain('aria-label="Stop detected browser');
    expect(old).not.toContain("It can only be closed");
  });
  test("a view that ended is asked for again by itself, and not while it is live", async () => {
    let stream = "ended";
    let push = (_: { id: string }) => {};
    const sent: string[] = [];
    const feed = { state: () => ({ tabs: [], url: "", stream }), on: (_: string, cb: typeof push) => ((push = cb), () => {}), subscribe: () => sent.push("sub"), unsubscribe: () => sent.push("unsub") } as unknown as BrowserFeed;
    const stop = watchSeen(feed, "b-seen-1", () => {}, 1);
    await Bun.sleep(20);
    expect(sent).toEqual(["sub", "unsub", "sub"]);
    stream = "live";
    push({ id: "b-seen-1" });
    await Bun.sleep(20);
    expect(sent.length).toBe(3);
    stop();
  });
  test("the labels of a detected browser have Indonesian words", () => {
    setCurrentLang("id");
    try {
      expect(seenMeta(seen(), 61_000)).toBe("Dimulai di luar claude-manager · terlihat 1:00");
      expect(seenStarterText(seen({ starter: { agentType: null, cwd: null } }))).toBe("Agent");
      expect(viewStatusLabel("ended", "b-seen-1")).toBe("Berjalan di luar obrolan ini");
      expect(viewStatusLabel("connecting", "b-1")).toBe("Menyambung");
      const out = renderToStaticMarkup(createElement(SeenRow, { seen: seen({ kind: "chrome-debug-pipe" }), now: 61_000, onStopped: () => {} }));
      expect(out).toContain("Browser ini berjalan tanpa jalur untuk ditonton, jadi hanya keterangannya yang bisa ditampilkan.");
      expect(seenMeta(seen({ copy: "cm" }), 61_000)).toBe("Dibuka oleh salinan uji claude-manager (cm) · terlihat 1:00");
    } finally {
      setCurrentLang("en");
    }
  });
  test("a page on this computer reads 'This computer (port N)', not 'local app'", () => {
    expect(cardPlace("http://127.0.0.1:5981/login")).toBe("This computer (port 5981)/login");
    expect(cardPlace("http://localhost/")).toBe("This computer");
    expect(cardPlace("https://example.com/pay")).toBe("example.com/pay");
    expect(cardPlace("")).toBe("");
  });
});
