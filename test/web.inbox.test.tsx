import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { TgHistoryItem, TgHistoryPage } from "../src/telegram/telegram.verbs.types.ts";
import { renderPage } from "../src/web/app.routes.tsx";
import { InboxList } from "../src/web/components/inbox.list.tsx";
import { parseHash } from "../src/web/lib/hash.route.ts";
import { buildConversations, conversationHref, loadConversations, loadNeeds } from "../src/web/lib/inbox.conversations.ts";
import { needsYou, rowText } from "../src/web/lib/inbox.view.ts";
import type { ReviewItem } from "../src/web/lib/messages.client.ts";
import type { PeerThread } from "../src/web/lib/peers.client.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { itemShown, NAV_GROUPS } from "../src/web/lib/shell.routes.ts";

const NOW = Date.UTC(2026, 11, 20, 12, 0);
const thread = (id: string, over: Partial<PeerThread> = {}): PeerThread => ({ id, title: `Thread ${id}`, members: 2, paused: false, unread: 0, lastAt: NOW - 60_000, ...over });
const waiting = (threadId: string, at: number, over: Partial<ReviewItem> = {}): ReviewItem => ({
  id: `D:${at}`, fromDevice: "D", msgId: String(at), threadId, target: "me/x", toHandle: null, state: "waiting", at, expiresAt: NOW + 1e9, decidedAt: null, decidedBy: null, tag: "A1B2", name: "budi", text: "SECRET BODY", ...over,
});
const tgItem = (at: string): TgHistoryItem => ({ id: 1, at, from: "bot", kind: "message", text: "hi", replyTo: null, media: null, buttons: [], forwarded: false, viaDashboard: false, status: "received" });
const tg = (over: Partial<TgHistoryPage> = {}): TgHistoryPage => ({ messages: [tgItem(new Date(NOW - 5_000).toISOString())], more: false, queued: [], linked: true, bot: { name: "Bot", username: "bot" }, ...over });

describe("buildConversations", () => {
  test("waiting items join their thread: count up, lastAt the later of the two", () => {
    const [c] = buildConversations({ threads: [thread("T1", { lastAt: NOW - 10 })], waiting: [waiting("T1", NOW - 5), waiting("T1", NOW - 99)], telegram: null });
    expect(c).toMatchObject({ id: "t:T1", kind: "thread", waiting: 2, lastAt: NOW - 5, threadId: "T1" });
  });

  test("a waiting item without a thread here is its own row, titled by the sender", () => {
    const rows = buildConversations({ threads: [], waiting: [waiting("GONE", NOW - 5)], telegram: null });
    expect(rows).toEqual([expect.objectContaining({ id: "w:GONE", kind: "waiting", title: "budi #A1B2", waiting: 1, lastAt: NOW - 5 })]);
  });

  test("Telegram shows only when linked and the host runs; its lastAt is the last row", () => {
    const ids = (t: TgHistoryPage | null) => buildConversations({ threads: [], waiting: [], telegram: t }).map((c) => c.id);
    expect(ids(tg())).toEqual(["telegram"]);
    expect(ids(tg({ linked: false }))).toEqual([]);
    expect(ids(tg({ hostDown: true }))).toEqual([]);
    expect(ids(null)).toEqual([]);
    expect(buildConversations({ threads: [], waiting: [], telegram: tg() })[0]!.lastAt).toBe(NOW - 5_000);
  });

  test("newest first, a thread without messages last, ties by title", () => {
    const rows = buildConversations({
      threads: [thread("A", { title: "b", lastAt: null }), thread("B", { title: "a", lastAt: null }), thread("C", { title: "z", lastAt: NOW - 1000 }), thread("D", { title: "y", lastAt: NOW })],
      waiting: [], telegram: tg(),
    });
    expect(rows.map((c) => c.id)).toEqual(["t:D", "t:C", "telegram", "t:B", "t:A"]);
  });

  test("unread, paused and muted carry over", () => {
    const [c] = buildConversations({ threads: [thread("T1", { unread: 3, paused: true, mutedUntil: NOW + 1 })], waiting: [], telegram: null });
    expect(c).toMatchObject({ unread: 3, paused: true, muted: true });
  });
});

describe("InboxList", () => {
  const html = renderToStaticMarkup(createElement(InboxList, {
    current: "t:T1", show: "all",
    items: buildConversations({ threads: [thread("T1", { unread: 2, mutedUntil: NOW + 1 }), thread("T2", { paused: true })], waiting: [waiting("T1", NOW)], telegram: null }),
  }));

  test("rows link to ?c=, mark the open one, and carry unread, waiting, muted and paused marks under Needs you", () => {
    expect(html).toContain(`href="${conversationHref("t:T1")}" data-inbox-row="true" data-companion-row="" aria-current="true"`);
    expect(html).toContain(`href="${conversationHref("t:T2")}"`);
    expect(html).toContain('aria-label="2 unread"');
    expect(html).toContain('title="Waiting"');
    expect(html).toContain('aria-label="Muted"');
    expect(html).toContain("Paused");
    expect(html).toMatch(/font-bold">Thread T1</); // unread
    expect(html).not.toMatch(/font-bold">Thread T2</);
    expect(html).toContain("Needs you</h2>");
  });

  test("44 px rows, a visible focus ring, never a member count and never a waiting message's body", () => {
    expect(html).toContain("min-h-11");
    expect(html).toContain("focus-ring");
    expect(html).not.toContain("members");
    expect(html).toContain("No messages yet");
    expect(html).not.toContain("SECRET BODY");
  });
});

describe("page and nav", () => {
  test("#/inbox renders the Inbox page", () => {
    const page = renderPage({ path: "/inbox", params: new URLSearchParams() } as Parameters<typeof renderPage>[0], { dataVersion: 0 } as Parameters<typeof renderPage>[1]);
    expect((page as { type: { name: string } }).type.name).toBe("InboxPage");
    const html = renderToStaticMarkup(page as Parameters<typeof renderToStaticMarkup>[0]);
    expect(html).toContain("Inbox");
    expect(html).toContain("Loading the inbox");
  });

  test("the Inbox item never hides: with no friends and no Telegram it is how a first device gets linked", () => {
    const inbox = NAV_GROUPS.flatMap((g) => g.items).find((i) => i.label === "Inbox")!;
    expect(inbox.tabs).toBeUndefined(); // one page, no strip
    for (const p of [{}, { remotes: false }, { feedback: false }, { remotes: false, feedback: false }]) expect(itemShown(inbox, p, "/")).toBe(true);
  });

  test("the old addresses replace themselves with the part of the Inbox they became, keeping join, add and the range", () => {
    const to = (hash: string) => {
      const el = renderPage(parseHash(hash), { dataVersion: 0 } as Parameters<typeof renderPage>[1]) as { type: { name: string }; props: { to: string } };
      return [el.type.name, el.props.to]; // SettingsRedirect uses location.replace, so Back never lands on the old address again
    };
    expect(to("#/messages")).toEqual(["SettingsRedirect", "#/inbox?show=needs"]);
    expect(to("#/contacts")).toEqual(["SettingsRedirect", "#/inbox?people=1"]);
    expect(to("#/telegram")).toEqual(["SettingsRedirect", "#/inbox?c=telegram"]);
    expect(to("#/feedback")).toEqual(["SettingsRedirect", "#/inbox?show=feedback"]);
    const joined = parseHash(to("#/contacts?join=cm-link%3AA-B&range=7d")[1]!).params;
    expect(Object.fromEntries(joined)).toEqual({ join: "cm-link:A-B", range: "7d", people: "1" });
    expect(parseHash(to("#/contacts?add=1")[1]!).params.get("add")).toBe("1");
  });
});

describe("loadConversations", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; resetSession(); });
  const answer = (map: (path: string) => Response) => { globalThis.fetch = ((url: string) => Promise.resolve(map(String(url)))) as unknown as typeof fetch; };

  test("one failing part is reported and the rest still lists", async () => {
    answer((u) => u.includes("/api/telegram/") ? Response.json({ error: "boom" }, { status: 500 })
      : u.includes("/review") ? Response.json({ items: [waiting("T1", NOW)], settings: {} })
      : Response.json({ threads: [thread("T1")] }));
    const r = await loadConversations();
    expect(r.refused).toBe(false);
    expect(r.failed).toEqual(["Telegram"]);
    expect(r.waiting).toBe(1);
    expect(r.conversations.map((c) => c.id)).toEqual(["t:T1"]);
  });

  test("a message without an automatic reply needs the owner only while it is undecided; the badge counts by the same rule", async () => {
    const theirs = { text: "hi", who: { name: "Rusa", animal: null, device: "d", project: null }, mine: false, auto: false };
    const threads = [
      thread("OFF", { desk: "off", last: theirs }), thread("FAILED", { desk: "failed", last: theirs }), thread("GIVEN", { desk: "failed", last: theirs }),
      thread("CALM", { desk: "replied", last: theirs }), thread("ASKS", { waiting: 1 }),
    ];
    answer((u) => u.includes("/api/telegram/") ? Response.json(tg())
      : u.includes("state=direct") ? Response.json({ items: [waiting("OFF", NOW, { state: "direct" }), waiting("FAILED", NOW, { state: "direct" })], settings: {} })
      : u.includes("/review") ? Response.json({ items: [waiting("ASKS", NOW)], settings: {} })
      : Response.json({ threads }));
    const { conversations } = await loadConversations();
    expect(conversations.filter(needsYou).map((c) => c.id).sort()).toEqual(["t:ASKS", "t:FAILED", "t:OFF"]);
    expect(await loadNeeds()).toBe(3);
  });

  test("an answer on its way to the manager doesn't need the owner; an older one that failed still does", async () => {
    const running = (id: string, n: number, desk: "running" | "manager-running" = "running") => thread(id, { waiting: n, desk }); // the server counts an answer until the manager has it
    const direct = (id: string, desk: ReviewItem["desk"]) => waiting(id, NOW, { state: "direct", desk });
    answer((u) => u.includes("/api/telegram/") ? Response.json(tg())
      : u.includes("state=direct") ? Response.json({ items: [direct("QUEUED", null), direct("CENTRAL", null), direct("OLDER", "failed"), direct("OLDER", null)], settings: {} })
      : u.includes("/review") ? Response.json({ items: [waiting("BOTH", NOW)], settings: {} })
      : Response.json({ threads: [running("QUEUED", 1), running("CENTRAL", 1, "manager-running"), running("OLDER", 2), running("BOTH", 1)] }));
    const { conversations } = await loadConversations();
    expect(conversations.filter(needsYou).map((c) => [c.id, c.waiting]).sort()).toEqual([["t:BOTH", 1], ["t:OLDER", 1]]);
    expect(await loadNeeds()).toBe(2);
  });

  test("Telegram's row shows its last message as plain words, or what kind of file it was", () => {
    const row = (over: Partial<TgHistoryItem>) => rowText(buildConversations({ threads: [], waiting: [], telegram: tg({ messages: [{ ...tgItem(new Date(NOW).toISOString()), ...over }] }) })[0]!);
    expect(row({ text: "**Done.** See `log`" })).toBe("Bot: Done. See log");
    expect(row({ text: "", from: "owner", media: { type: "photo", file: null } as TgHistoryItem["media"] })).toBe("You: Photo");
  });
});
