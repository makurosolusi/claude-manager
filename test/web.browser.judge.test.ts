import { afterEach, describe, expect, test } from "bun:test";
import type { HistorySession } from "../src/browser/browser.history.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import {
  browserAdvice, browserVerdict, idleOwn, isLeftover, leftovers, orderProfiles, profileChoices, profileLine, recentCards, startPlaces,
  type BrowserFacts, type ProfileView, type RecentPage,
} from "../src/web/lib/browser.judge.ts";
import type { BrowserSession } from "../src/web/lib/browser.view.ts";
import type { ManagerFields } from "../src/web/lib/browser.who.ts";

// test-only fixtures
const NOW = Date.parse("2026-12-26T12:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MB = 1024 ** 2;
const iso = (ago: number) => new Date(NOW - ago).toISOString();
const managers: ManagerFields[] = [
  { id: "m1", callName: "Parrot", agent: "manager", animal: "parrot", cwd: "/w/shop" },
  { id: "m2", callName: "Owl", agent: "manager", animal: "owl", cwd: "/w/blog" },
];
const profile = (name: string, o: Partial<ProfileView> = {}): ProfileView => ({
  name, note: "", createdAt: iso(10 * DAY), lastLoginAt: null, lastUsedAt: iso(6 * HOUR), heldBy: null, bytes: 100 * MB, sessions: 2, lastBy: { by: "m1", agent: "coder" }, own: false, ownerUsed: false, ownerTracked: true, ...o,
});
const old = (name: string, o: Partial<ProfileView> = {}) => profile(name, { lastUsedAt: iso(4 * DAY), ...o });
const session = (o: Partial<BrowserSession> = {}): BrowserSession =>
  ({ id: "b-1", profile: "default", clone: null, control: "agent", attention: null, headed: false, startedBy: "agent", attached: null, login: false, owner: { agent: "coder", callerId: "m1" }, ...o }) as BrowserSession;
const page = (o: Partial<RecentPage> = {}): RecentPage => ({ session: "b-9", profile: "default", target: "example.com/pay", at: NOW - 6 * HOUR, by: "m1", agent: "coder", outcome: "done", thumb: "1.jpg", ...o });
const run = (id: string, o: Partial<HistorySession> = {}): HistorySession => ({
  id, agent: "coder", profile: "default", by: "m1", firstTs: NOW - 2 * HOUR, lastTs: NOW - HOUR, actions: 3, thumbs: 1, firstTarget: "a.com", lastTarget: "127.0.0.1:5895/login",
  net: 0, pageErr: 0, loops: 0, outcome: "failed", failure: { verb: "wait", reason: "timeout", timeoutMs: 25_000, target: "127.0.0.1:5895/login" }, durationMs: 1, ...o,
});
const facts = (o: Partial<BrowserFacts> = {}): BrowserFacts => ({ sessions: [], profiles: [], recent: [], history: [], managers, cap: 3, ...o });
const NONE: ReadonlySet<string> = new Set();

afterEach(() => setCurrentLang("en"));

describe("header line", () => {
  test("a held click or a site's question needs the owner, without Take over", () => {
    const gate = { key: "", verb: "click", name: "Log in", at: 1, answer: null };
    expect(browserVerdict(facts({ sessions: [session({ gate, control: "owner" })] }), NOW)).toEqual({ level: "warn", title: "Parrot needs you", line: "May I click Log in? · room for 2 more", takeOver: undefined });
    setCurrentLang("id");
    expect(browserVerdict(facts({ sessions: [session({ gate })] }), NOW).line).toStartWith("Boleh saya klik Log in? · ");
    setCurrentLang("en");
    const ask = { id: "p1", origin: "https://example.com", wants: ["camera" as const], at: 1, computer: "mac" };
    expect(browserVerdict(facts({ sessions: [session({ ask, gate, attention: "example.com wants the camera" })] }), NOW)).toMatchObject({ line: "Example.com wants to use the camera · room for 2 more", takeOver: undefined });
    expect(browserVerdict(facts({ sessions: [session({ gate: null })] }), NOW).level).toBe("good");
  });

  test("an agent that needs the owner comes first, with Take over", () => {
    const v = browserVerdict(facts({ sessions: [session(), session({ id: "b-2", attention: "a CAPTCHA", owner: { agent: "coder", callerId: "m2" } } as Partial<BrowserSession>)] }), NOW);
    expect(v).toEqual({ level: "warn", title: "Owl needs you", line: "A CAPTCHA · room for 1 more", takeOver: "b-2" });
  });
  test("open browsers: who is working, room left, none left", () => {
    expect(browserVerdict(facts({ sessions: [session()] }), NOW)).toMatchObject({ title: "1 browser open", line: "Parrot is working · room for 2 more" });
    const two = [session(), session({ id: "b-2", owner: { agent: "coder", callerId: "m2" } } as Partial<BrowserSession>)];
    expect(browserVerdict(facts({ sessions: two, cap: 2 }), NOW)).toMatchObject({ title: "2 browsers open", line: "Parrot and Owl are working · no room for another: close one first" });
    const mine = session({ startedBy: "owner", control: "owner", owner: { agent: "owner" } } as Partial<BrowserSession>);
    expect(browserVerdict(facts({ sessions: [mine], cap: null }), NOW).line).toBe("You are using it");
  });
  test("more than two managers: two names, then how many others", () => {
    const crew = ["Parrot", "Owl", "Otter", "Fox"].map((callName, i): ManagerFields => ({ id: `m${i + 1}`, callName, agent: "manager", animal: "owl", cwd: "/w/shop" }));
    const sessions = crew.map((m) => session({ id: `b-${m.id}`, owner: { agent: "coder", callerId: m.id } } as Partial<BrowserSession>));
    const f = facts({ sessions, managers: crew, cap: 6 });
    expect(browserVerdict(f, NOW).line).toBe("Parrot, Owl and 2 more are working · room for 2 more");
    setCurrentLang("id");
    expect(browserVerdict(f, NOW).line).toBe("Parrot, Owl dan 2 lainnya sedang bekerja · muat 2 lagi");
  });
  test("nothing open: the last use, and nothing made up", () => {
    expect(browserVerdict(facts({ recent: [page()] }), NOW)).toEqual({ level: "good", title: "No browser is open", line: "Parrot used one 6h ago · room for 3 at once" });
    expect(browserVerdict(facts({ cap: null }), NOW).line).toBe("");
    expect(browserVerdict(facts({ recent: [page({ at: NaN })] }), NOW).line).toBe("Room for 3 at once");
    expect(browserVerdict(facts({ recent: "failed" }), NOW).line).toBe("Could not read the history · room for 3 at once");
    expect(browserVerdict(facts({ sessions: null }), NOW)).toEqual({ level: "unknown", title: "Checking the browsers…", line: "" });
    expect(browserVerdict(facts({ sessions: "failed" }), NOW).title).toBe("Could not read the browsers");
  });
  test("the video panel's browser is not one; a clock ahead reads just now; a gone manager keeps a name", () => {
    const v = browserVerdict(facts({ sessions: [session({ video: true })], recent: [page({ at: NOW + HOUR, by: "gone" })] }), NOW);
    expect(v.title).toBe("No browser is open");
    expect(v.line).toContain("used one just now");
    expect(v.line).not.toContain("gone");
  });
  test("Indonesian", () => {
    setCurrentLang("id");
    expect(browserVerdict(facts({ recent: [page()] }), NOW)).toMatchObject({ title: "Tidak ada browser yang terbuka", line: "Parrot memakainya 6 jam lalu · muat 3 sekaligus" });
    expect(browserVerdict(facts({ sessions: [session()] }), NOW)).toMatchObject({ title: "1 browser terbuka", line: "Parrot sedang bekerja · muat 2 lagi" });
  });
});

describe("leftovers", () => {
  test("only an unused profile nothing relies on, older than 3 days", () => {
    expect(isLeftover(old("qa"), NOW)).toBe(true);
    for (const p of [old("default"), old("video", { own: true }), old("n", { note: "keep" }), old("l", { lastLoginAt: iso(9 * DAY) }), old("h", { heldBy: "m1" }), old("o", { ownerUsed: true })])
      expect(isLeftover(p, NOW)).toBe(false);
    expect(isLeftover(profile("edge", { lastUsedAt: iso(3 * DAY) }), NOW)).toBe(false);
    expect(isLeftover(profile("edge", { lastUsedAt: iso(3 * DAY + 1) }), NOW)).toBe(true);
    expect(isLeftover(profile("ahead", { lastUsedAt: iso(-DAY) }), NOW)).toBe(false);
    expect(isLeftover(profile("broken", { lastUsedAt: "nope" }), NOW)).toBe(false);
    expect(isLeftover(profile("never", { lastUsedAt: null }), NOW)).toBe(true);
  });
  test("one from before the tracking is never offered; it stays in the list with its age", () => {
    const before = profile("before", { ownerTracked: undefined, lastUsedAt: iso(40 * DAY) });
    expect(isLeftover(before, NOW)).toBe(false);
    expect(orderProfiles([before], [], NOW)).toEqual({ main: [before], leftovers: [] });
    expect(profileLine(before, managers, [], NOW)).toStartWith("Not used for 40 days · ");
  });
  test("the way out of a full cap is the owner's browser idle longest, not the oldest", () => {
    const own = (id: string, createdAt: number, lastBeat: number) => session({ id, createdAt, lastBeat, startedBy: "owner", control: "owner" } as Partial<BrowserSession>);
    const two = [own("old-but-busy", 1, 100), own("idle", 2, 10)];
    expect(idleOwn(two, 2)?.id).toBe("idle");
    expect(idleOwn(two, 3)).toBeUndefined();
    expect(idleOwn([session(), session()], 2)).toBeUndefined();
  });
  test("watch-only and video browsers take places: room and the way out count them like the server", () => {
    const mine = session({ startedBy: "owner", control: "owner" } as Partial<BrowserSession>);
    expect(browserVerdict(facts({ sessions: [mine], cap: 3, seen: 1, video: 1 }), NOW).line).toEndWith("no room for another: close one first");
    expect(browserVerdict(facts({ cap: 3, seen: 2 }), NOW).line).toBe("Room for 1 more");
    expect(idleOwn([mine], 2, 1)).toBe(mine);
  });
  test("an old list behind a failing refresh gives no verdict", () => {
    const stale = "Last checked 5 min ago; could not refresh";
    expect(browserVerdict(facts({ sessions: [session()], stale }), NOW)).toEqual({ level: "unknown", title: stale, line: "" });
  });
  test("sizes add up, and say when one is unknown", () => {
    expect(leftovers([], NOW)).toEqual({ profiles: [], bytes: 0, bytesKnown: true });
    expect(leftovers([old("a"), old("b", { bytes: null }), profile("c")], NOW)).toMatchObject({ bytes: 100 * MB, bytesKnown: false });
  });
});

describe("worth doing", () => {
  test("nothing to say for nothing", () => {
    expect(browserAdvice(facts(), NONE, NOW)).toEqual([]);
    expect(browserAdvice(facts({ sessions: null, profiles: null, history: "failed" }), NONE, NOW)).toEqual([]);
  });
  test("leftovers: singular, plural, size only when known, never a profile a browser is on", () => {
    expect(browserAdvice(facts({ profiles: [old("a")] }), NONE, NOW)).toMatchObject([{ id: "leftovers", name: "1 profile looks like a leftover · 100.0 MB", names: ["a"], action: "Move to Trash" }]);
    expect(browserAdvice(facts({ profiles: [old("a"), old("b", { bytes: null })] }), NONE, NOW)[0]!.name).toBe("2 profiles look like leftovers");
    expect(browserAdvice(facts({ profiles: [old("a")], sessions: [session({ profile: "a", clone: "c" })] }), NONE, NOW)).toEqual([]);
    expect(browserAdvice(facts({ profiles: [old("a")], sessions: null }), NONE, NOW)).toEqual([]);
    expect(browserAdvice(facts({ profiles: [old("a")] }), new Set(["leftovers"]), NOW)).toEqual([]);
  });
  test("leftovers: advice from 10 MB together; below that they only stay in the list", () => {
    const two = (second: number) => [old("a", { bytes: 4 * MB }), old("b", { bytes: second })];
    expect(browserAdvice(facts({ profiles: two(6 * MB - 1) }), NONE, NOW)).toEqual([]);
    expect(browserAdvice(facts({ profiles: two(6 * MB) }), NONE, NOW)).toMatchObject([{ id: "leftovers", names: ["a", "b"] }]);
    expect(orderProfiles(two(1), [], NOW).leftovers).toHaveLength(2);
  });
  test("leftovers: says only that no login is recorded", () => {
    const why = () => browserAdvice(facts({ profiles: [old("a")] }), NONE, NOW)[0]!.why;
    expect(why()).toBe("Not used for 3 days, no login recorded");
    setCurrentLang("id");
    expect(why()).toBe("Tidak dipakai 3 hari, tidak ada login yang tercatat");
  });
  test("failed: the sentence and the session, in both languages", () => {
    const f = facts({ history: [run("b-7")] });
    expect(browserAdvice(f, NONE, NOW)).toEqual([{
      kind: "failed", id: "failed:b-7", session: "b-7", tone: "warning", action: "See what happened",
      name: "Parrot's last browser stopped on an error", why: "Timed out after 25 s on This computer (port 5895)/login",
    }]);
    expect(browserAdvice(facts({ history: [run("b-7", { by: undefined, agent: "owner" })] }), NONE, NOW)[0]!.name).toBe("Your last browser stopped on an error");
    setCurrentLang("id");
    expect(browserAdvice(f, NONE, NOW)[0]).toMatchObject({ name: "Browser terakhir Parrot berhenti karena error", why: "Waktu habis setelah 25 dtk di Komputer ini (port 5895)/login" });
  });
  test("failed: gone once the same driver went well later, or after a day", () => {
    const later = run("b-8", { lastTs: NOW - 60_000, outcome: "done", failure: null });
    expect(browserAdvice(facts({ history: [run("b-7"), later] }), NONE, NOW)).toEqual([]);
    expect(browserAdvice(facts({ history: [run("b-7"), { ...later, by: "m2" }] }), NONE, NOW)).toHaveLength(1);
    expect(browserAdvice(facts({ history: [run("b-7", { lastTs: NOW - DAY - 1 })] }), NONE, NOW)).toEqual([]);
  });
});

describe("profiles", () => {
  test("the line has only what is known", () => {
    const p = profile("default", { lastLoginAt: iso(3 * DAY), sessions: 189, bytes: 932 * MB });
    expect(profileLine(p, managers, [], NOW)).toBe("Used 6h ago by Parrot · Logged in 3d ago · 189 sessions · 932.0 MB");
    expect(profileLine(profile("new", { lastUsedAt: null, sessions: 0, bytes: null }), managers, [], NOW)).toBe("Not used yet");
    expect(profileLine(profile("bad", { lastUsedAt: "nope", sessions: 1, bytes: null }), managers, [], NOW)).toBe("1 session");
    expect(profileLine(old("video", { own: true, sessions: 0, bytes: null }), managers, [], NOW)).toBe("Used by the video panel");
    setCurrentLang("id");
    expect(profileLine(p, managers, [], NOW)).toBe("Dipakai Parrot 6 jam lalu · Login 3 hari lalu · 189 sesi · 932,0 MB");
  });
  test("in use: by a live session, by a copy, and by a holder nobody can name", () => {
    const p = profile("qa", { sessions: 0, bytes: null });
    expect(profileLine(p, managers, [session({ profile: "qa" })], NOW)).toBe("In use by Parrot");
    expect(profileLine(p, managers, [session({ profile: "qa", clone: "c" })], NOW)).toBe("In use by Parrot");
    expect(profileLine({ ...p, heldBy: "m2" }, managers, [], NOW)).toBe("In use by Owl");
    expect(profileLine({ ...p, heldBy: "4f1c-session-id" }, managers, [], NOW)).toBe("In use");
  });
  test("order: in use, then last use; leftovers apart", () => {
    const list = [old("stale"), profile("older", { lastUsedAt: iso(DAY) }), profile("new"), old("busy")];
    const { main, leftovers: rest } = orderProfiles(list, [session({ profile: "busy" })], NOW);
    expect(main.map((p) => p.name)).toEqual(["busy", "new", "older"]);
    expect(rest.map((p) => p.name)).toEqual(["stale"]);
    expect(orderProfiles([], [], NOW)).toEqual({ main: [], leftovers: [] });
  });
  test("the menu: last used first, a busy one says it opens a copy", () => {
    const long = "a".repeat(120);
    const rows = profileChoices([old(long), profile("qa")], [session({ profile: "qa" })], managers, NOW);
    expect(rows.map((r) => [r.name, r.inUse])).toEqual([["qa", true], [long, false]]);
    expect(rows[0]!.line).toBe("In use by Parrot: opens a copy");
    setCurrentLang("id");
    expect(profileChoices([profile("qa")], [session({ profile: "qa" })], managers, NOW)[0]!.line).toBe("Sedang dipakai Parrot: yang dibuka salinannya");
  });
});

describe("places and recent pages", () => {
  test("recent first, then the most used; http for this machine; no doubles; five at most", () => {
    const got = startPlaces(["http://localhost:5895/", "https://google.com"], [
      { target: "a.com", count: 1 }, { target: "127.0.0.1:5895", count: 9 }, { target: "google.com/", count: 8 }, { target: "192.168.1.4:80/x", count: 7 },
      { target: "example.com/pay", count: 6 }, { target: "blank", count: 5 }, { target: "", count: 4 }, { target: "b.com", count: 3 },
    ]);
    expect(got.map((p) => p.url)).toEqual(["http://localhost:5895", "https://google.com", "http://192.168.1.4/x", "https://example.com/pay", "https://b.com"]);
    expect(got[0]!.label).toBe("This computer (port 5895)");
    expect(startPlaces([], [])).toEqual([]);
  });
  test("a card", () => {
    expect(recentCards([page()], managers, NOW)).toEqual([{
      session: "b-9", profile: "default", thumb: "1.jpg", name: "example.com/pay", who: "Parrot", when: "6h ago", outcome: "done", outcomeText: "Completed",
      url: "https://example.com/pay", history: "#/browser?tab=history&open=b-9",
    }]);
    expect(recentCards([page({ at: NaN, agent: "owner", by: undefined, target: "" })], managers, NOW)[0]).toMatchObject({ when: "", who: "You", url: null, name: "" });
    setCurrentLang("id");
    expect(recentCards([page()], managers, NOW)[0]).toMatchObject({ when: "6 jam lalu", outcomeText: "Selesai" });
    expect(recentCards([], managers, NOW)).toEqual([]);
  });
});
