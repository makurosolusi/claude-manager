import { describe, expect, test } from "bun:test";
import type { TgHistoryPage } from "../src/telegram/telegram.verbs.types.ts";
import { buildConversations, type Conversation } from "../src/web/lib/inbox.conversations.ts";
import { FILTERS, filterRows, needsCount, needsYou, rowName, rowText, searchRows, sortRows } from "../src/web/lib/inbox.view.ts";
import type { Pace } from "../src/web/lib/inbox.thread.view.ts";
import type { ReviewItem } from "../src/web/lib/messages.client.ts";
import type { PeerPerson, PeerThread } from "../src/web/lib/peers.client.ts";

const NOW = Date.UTC(2026, 11, 22, 12, 0);
const person = (name: string, device: string): PeerPerson => ({ name, animal: null, device, project: "app" });
const rusa = person("Rusa", "Nabila");
const you = person("You", "laptop");
const thread = (id: string, over: Partial<PeerThread> = {}): PeerThread => ({
  id, title: `Thread ${id}`, members: 2, paused: false, unread: 0, lastAt: NOW, kind: "friend", people: [rusa], last: { text: "hello", who: rusa, mine: false, auto: false }, waiting: 0, desk: null, ...over,
});
const item = (threadId: string, at: number, ask: string | null): ReviewItem => ({
  id: `D:${at}`, fromDevice: "D", msgId: String(at), threadId, target: "me/x", toHandle: null, state: "waiting", at, expiresAt: NOW + 1e9, decidedAt: null, decidedBy: null, tag: "A1B2", name: "budi", ask,
});
const row = (over: Partial<PeerThread> & Pace = {}, waiting: ReviewItem[] = []): Conversation => buildConversations({ threads: [thread("T", over)], waiting, telegram: null })[0]!;
const tg: TgHistoryPage = { messages: [{ id: 1, at: new Date(NOW).toISOString(), from: "owner", kind: "message", text: "ok, go on", replyTo: null, media: null, buttons: [], forwarded: false, viaDashboard: false, status: "received" }], more: false, queued: [], linked: true, bot: { name: "Bot", username: "bot" } };

describe("row wording", () => {
  test("who said what", () => {
    expect(rowText(row({ last: { text: "ok, go on", who: you, mine: true, auto: false } }))).toBe("You: ok, go on");
    expect(rowText(row({ last: { text: "merged and installed", who: person("Kambing", "laptop"), mine: true, auto: false } }))).toBe("Kambing: merged and installed");
    expect(rowText(buildConversations({ threads: [], waiting: [], telegram: tg })[0]!)).toBe("You: ok, go on");
    expect(rowText(row({ last: { text: "", who: rusa, mine: false, auto: false } }))).toBe("Rusa: sent a file");
  });

  test("Asks, from the newest waiting request", () => {
    const c = row({ waiting: 2, desk: "replied" }, [item("T", NOW - 10, "old thing"), item("T", NOW - 1, "fix the login page")]);
    expect(rowText(c)).toBe("Asks: fix the login page");
  });

  test("Replying, Not answered and Paused; a busy manager and an unknown reason", () => {
    expect(rowText(row({ desk: "running" }))).toBe("Replying…");
    expect(rowText(row({ desk: "running", why: "busy" }))).toBe("Reads it when it is done");
    expect(rowText(row({ desk: "running", why: "moon" }))).toBe("Replying…");
    expect(rowText(row({ why: "loop" }))).toBe("Paused");
    expect(rowText(row({ why: "loop", goesAt: NOW + 1 }))).toBe("Rusa: hello"); // only slowed
    expect(rowText(row({ desk: "failed" }))).toBe("Not answered");
    expect(rowText(row({ desk: "off" }))).toBe("Rusa: hello"); // the conversation says why
    expect(rowText(row({ paused: true, desk: "off" }))).toBe("Paused");
    expect(rowText(row({ desk: "failed", last: { text: "written by hand", who: you, mine: true, auto: false } }))).toBe("You: written by hand");
    expect(rowText(row({ desk: "quiet" }))).toBe("Rusa: hello");
  });

  test("a waiting message without a thread here still reads", () => {
    const [c] = buildConversations({ threads: [], waiting: [item("GONE", NOW, null)], telegram: null });
    expect(rowText(c!)).toBe("A friend's message");
    expect(rowName(c!)).toBe("budi #A1B2");
  });

  test("names: the person and place, two local managers joined", () => {
    expect(rowName(row())).toBe("Rusa · Nabila");
    expect(rowName(row({ kind: "local", people: [person("Baru", "laptop"), person("Kambing", "laptop")] }))).toBe("Baru and Kambing");
    expect(rowName(row({ people: [] }))).toBe("Thread T");
    expect(rowName(buildConversations({ threads: [], waiting: [], telegram: tg })[0]!)).toBe("Telegram");
  });
});

describe("needs you, sorting, filters, search, counts", () => {
  const list = buildConversations({
    threads: [
      thread("new", { lastAt: NOW }),
      thread("asks", { lastAt: NOW - 3000, waiting: 1 }),
      thread("failed", { lastAt: NOW - 4000, desk: "failed" }),
      thread("paused", { lastAt: NOW - 5000, paused: true, kind: "mine", people: [person("Baru", "desk-pc")] }),
      thread("stopped", { lastAt: NOW - 6000, paused: true, kind: "local", people: [person("Koala", "laptop")] }),
      thread("mine", { lastAt: NOW - 1000, kind: "mine", people: [person("Kambing", "desk-pc")] }),
    ],
    waiting: [item("asks", NOW - 3000, "fix it")], telegram: { ...tg, messages: [{ ...tg.messages[0]!, at: new Date(NOW - 2000).toISOString() }] },
  });
  const ids = (l: readonly Conversation[]) => l.map((c) => c.id);

  test("Needs you counts requests, stops and failures only: what goes in by itself, an answer, and a reply that was not allowed don't count", () => {
    const held = { ...item("T", NOW, null), held: "unable" } as ReviewItem;
    expect([row({ waiting: 1 }, [held]), row({ waiting: 2 }), row({ desk: "off" }), row({ why: "day", goesAt: NOW + 1 })].map((c) => [c.waiting, needsYou(c)])).toEqual([[0, false], [0, false], [0, false], [0, false]]);
    expect([row({ waiting: 2 }, [held, item("T", NOW, "fix it")]), row({ why: "loop" }), row({ desk: "failed" })].map((c) => [c.waiting, needsYou(c)])).toEqual([[1, true], [0, true], [0, true]]);
    const [gone] = buildConversations({ threads: [], waiting: [item("GONE", NOW, null)], telegram: null });
    expect(needsYou(gone!)).toBe(false);
  });
  test("two managers here that stopped by themselves need nothing from him, and the row says they stopped", () => {
    const here = row({ kind: "local", why: "loop" });
    expect([needsYou(here), rowText(here)]).toEqual([false, "Stopped"]);
    expect(needsYou(row({ kind: "local", waiting: 1 }, [item("T", NOW, "fix it")]))).toBe(true);
  });
  test("Needs you: a request, a failed reply or a stop with another device", () => {
    expect(ids(list.filter(needsYou))).toEqual(["t:asks", "t:failed", "t:paused"]);
    expect(needsCount(list)).toBe(3);
  });

  test("Needs you sorts first, then newest", () => {
    expect(ids(sortRows(list))).toEqual(["t:asks", "t:failed", "t:paused", "t:new", "t:mine", "telegram", "t:stopped"]);
  });

  test("filters", () => {
    expect(FILTERS.map((f) => f.label)).toEqual(["All", "Needs you", "Chat", "Friends", "Managers", "Telegram", "Feedback"]);
    expect(ids(filterRows(list, "all"))).toEqual(ids(list));
    expect(ids(filterRows(list, "needs"))).toEqual(["t:asks", "t:failed", "t:paused"]);
    expect(ids(filterRows(list, "friends"))).toEqual(["t:new", "t:asks", "t:failed"]);
    expect(ids(filterRows(list, "managers"))).toEqual(["t:mine", "t:paused", "t:stopped"]);
    expect(ids(filterRows(list, "telegram"))).toEqual(["telegram"]);
    expect(filterRows(list, "feedback")).toEqual([]);
  });

  test("search matches names and places, not message text", () => {
    expect(ids(searchRows(list, "  kamb "))).toEqual(["t:mine"]);
    expect(ids(searchRows(list, "nabila"))).toEqual(["t:new", "t:asks", "t:failed"]);
    expect(searchRows(list, "hello")).toEqual([]);
    expect(searchRows(list, "")).toHaveLength(list.length);
  });
});
