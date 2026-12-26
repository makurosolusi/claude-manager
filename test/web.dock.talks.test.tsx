import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TalkParts } from "../src/web/components/workspace.dock.people.tsx";
import type { Conversation } from "../src/web/lib/inbox.conversations.ts";
import { betweenRow, recentBetween, splitTalks } from "../src/web/lib/workspace.dock.talks.ts";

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
    expect(text(renderToStaticMarkup(createElement(TalkParts, { talks: [], now: NOW, others: "OTHERS" })))).toContain("Talks with people OTHERS");
  });
  test("headings, rows and the older link share one left edge", () => {
    const out = parts([talk("f", { group: "friend" }), talk("old", { lastAt: NOW - 30 * HOUR })]);
    expect(out).toMatch(/<ul aria-label="Conversations" class="-mx-2 /);
    expect(out).toMatch(/<a href="#\/inbox\?show=managers" class="focus-ring -mx-2 [^"]*self-start[^"]*px-2/);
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
  test("with no known state the line says when the last message came, once", () => {
    const out = parts([talk("Stock")]);
    expect(text(out)).toContain("Parrot and Owl · last message");
    expect(out.match(/<time /g)).toHaveLength(1);
    expect(text(out)).not.toContain("finished");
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
