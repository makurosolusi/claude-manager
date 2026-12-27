import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { TalkParts } from "../src/web/components/workspace.dock.people.tsx";
import type { Conversation } from "../src/web/lib/inbox.conversations.ts";
import type { PeersOverview } from "../src/web/lib/peers.client.ts";
import { betweenRow, placeNames, recentBetween, splitTalks, type PlaceName } from "../src/web/lib/workspace.dock.talks.ts";

// test-only fixtures
const NOW = Date.now();
const HOUR = 3_600_000;
const person = (name: string) => ({ name, animal: null, device: "Mac", project: "toko" });
const talk = (id: string, over: Partial<Conversation> = {}): Conversation => ({
  id: `t:${id}`, kind: "thread", title: id, detail: "2 members", lastAt: NOW - HOUR, unread: 0, waiting: 0, paused: false, muted: false, group: "local",
  people: [person("Parrot"), person("Owl")], ask: null, desk: null,
  last: { text: "machine sentence", who: person("Owl"), mine: true, auto: true }, ...over,
});
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const parts = (talks: Conversation[], panel = false) => renderToStaticMarkup(createElement(TalkParts, { talks, now: NOW, panel }));

describe("People card: talks between managers", () => {
  test("people and managers are apart, and an empty part has no label", () => {
    const friend = talk("f", { group: "friend" });
    expect(splitTalks([friend, talk("a"), talk("m", { group: "mine" })]).between.map((c) => c.id)).toEqual(["t:a", "t:m"]);
    expect(text(parts([friend]))).toContain("Talks with people");
    expect(text(parts([friend]))).not.toContain("Talks between managers");
    expect(text(parts([talk("a")]))).toContain("Talks between managers");
    expect(text(parts([talk("a")]))).not.toContain("Talks with people");
    expect(parts([])).toBe("");
  });
  test("contacts belong to the talks with people: who asks first, the others after", () => {
    const out = text(renderToStaticMarkup(createElement(TalkParts, { talks: [talk("f", { group: "friend", title: "Stock" })], now: NOW, asking: "ASKS", others: "OTHERS" })));
    expect(out).toMatch(/Talks with people ASKS .*machine sentence.*OTHERS/);
    expect(text(renderToStaticMarkup(createElement(TalkParts, { talks: [], now: NOW, others: "OTHERS" })))).toContain("Talks with people Contacts OTHERS");
  });
  test("each chat list stands in its own bordered box, the older link lined up with its rows; no chats, no box", () => {
    const box = '<div class="min-w-0 rounded-lg border py-1"><ul aria-label=';
    for (const panel of [false, true]) {
      const out = parts([talk("f", { group: "friend" }), talk("m"), talk("old", { lastAt: NOW - 30 * HOUR })], panel);
      expect(out.split(box)).toHaveLength(3);
      expect(out).not.toContain("-mx-2");
      expect(out).toMatch(/<a [^>]*class="focus-ring-inset [^"]* px-2 /);
    }
    expect(parts([talk("old", { lastAt: NOW - 30 * HOUR })])).toMatch(/<a href="#\/inbox\?show=managers" class="focus-ring inline-flex [^"]*self-start[^"]*px-2/);
    expect(renderToStaticMarkup(createElement(TalkParts, { talks: [], now: NOW, others: "OTHERS" }))).not.toContain(box);
  });
  test("a row is the subject, the names and the state, never the message", () => {
    const out = text(parts([talk("Fix the login", { desk: "running" })]));
    expect(out).toContain("Fix the login");
    expect(out).toContain("Parrot and Owl · still going");
    expect(out).not.toContain("machine sentence");
    expect(out).not.toContain("+");
  });
  test("a title of names alone is no subject", () => {
    for (const title of ["", "Parrot + Owl", "Owl and Parrot"]) expect(betweenRow(talk("x", { title, paused: true }))).toEqual({ title: "Talk between Parrot and Owl", names: null, state: "stopped" });
    expect(betweenRow(talk("Owl report")).title).toBe("Owl report");
  });
  test("the time stands at the right of every row; with no known state the second line holds the names alone", () => {
    const out = parts([talk("Stock"), talk("Parrot + Owl", { id: "t:bare" })]);
    expect(out.match(/shrink-0 text-\[11px\] text-muted-foreground"><time /g)).toHaveLength(2);
    expect(out).toContain(">Parrot and Owl</span>");
    expect(text(out)).not.toContain("last message");
    expect(out.match(/w-full min-w-0 truncate/g)).toHaveLength(1);
  });
  test("names read as the Managers part writes them; one it does not have is no longer here", () => {
    const me = "Mac";
    const peers: PeersOverview = {
      me: { deviceId: "me", tag: "0", name: me, hidden: [], projects: [] }, invites: [], linking: [],
      contacts: [{ deviceId: "o", tag: "1", name: "Office", trust: "mine", blocked: false, lastSeen: null, online: true, state: "active", via: null, listed: true, perms: { directory: true, call: true, projects: null },
        projects: [{ project: "shop", managers: [{ handle: "o/otter", address: "otter", label: "otter", name: null, call: "otter", status: "idle", task: null }] }] }],
    };
    const own = [{ choice: { handle: "chat:1", name: "Lobster", animal: null, project: "toko", device: "This computer", insert: "", task: null, status: "", head: { key: "", device: "This computer", face: "", trust: null, presence: null, online: true } }, words: "Idle", mark: null }];
    const place = placeNames(peers, own, NOW);
    expect(place(person("lobster"))).toBe("Lobster");
    expect(place({ ...person("OTTER"), device: "Office" })).toBe("Otter");
    expect(place(person("docs"))).toBe("docs (no longer here)");
    expect(place({ ...person("Lobster"), project: null })).toBe("Lobster (no longer here)");
    expect(place({ ...person("You"), project: null })).toBe("You");
    const gone = talk("x", { title: "", people: [person("lobster"), person("docs")], paused: true });
    const render = (p?: PlaceName) => renderToStaticMarkup(createElement(TalkParts, { talks: [gone], now: NOW, place: p }));
    expect(text(render(place))).toContain("Talk between Lobster and docs (no longer here)");
    expect(render(place)).toContain('<span class="font-normal text-muted-foreground"> (no longer here)</span>');
    expect(text(render())).toContain("Talk between lobster and docs ");
    expect(render()).not.toContain("no longer here");
    setCurrentLang("id");
    expect(placeNames(peers, own, NOW)(person("docs"))).toBe("docs (sudah tidak ada)");
    setCurrentLang("en");
  });
  test("what needs him says so", () => {
    expect(betweenRow(talk("x", { waiting: 1, ask: "Run it" })).state).toBe("waits for your answer");
    expect(betweenRow(talk("x", { group: "mine", paused: true })).state).toBe("stopped. Continue?");
    expect(betweenRow(talk("x", { desk: "failed", last: null })).state).toBe("not answered");
  });
  test("the last day, at most three, what needs him first; the rest behind one link", () => {
    const talks = [talk("a"), talk("b", { lastAt: NOW - 2 * HOUR }), talk("c", { lastAt: NOW - 3 * HOUR }), talk("d", { lastAt: NOW - 4 * HOUR }), talk("asks", { waiting: 1, lastAt: NOW - 50 * HOUR }), talk("old", { lastAt: NOW - 25 * HOUR })];
    const { listed, older } = recentBetween(talks, NOW);
    expect(listed.map((c) => c.title)).toEqual(["asks", "a", "b"]);
    expect(older).toBe(3);
    const out = parts(talks);
    expect(out).toContain('href="#/inbox?show=managers"');
    expect(text(out)).toContain("3 older talks");
    const all = parts(talks, true);
    expect(text(all)).toContain("old");
    expect(all).not.toContain("older talk");
  });
  test("only old talks: the label and the link stay", () => {
    const out = text(parts([talk("old", { lastAt: NOW - 30 * HOUR })]));
    expect(out).toContain("Talks between managers");
    expect(out).toContain("1 older talk");
  });
});
