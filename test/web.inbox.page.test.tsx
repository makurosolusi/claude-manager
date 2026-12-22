import { describe, expect, test } from "bun:test";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReportRow, reportHref } from "../src/web/components/inbox.feedback.tsx";
import { InboxChips, InboxList, listHref, MessageHits, rowLine, rowState } from "../src/web/components/inbox.list.tsx";
import { Choices, newestWith, newTargets, searchTargets } from "../src/web/components/inbox.new.tsx";
import type { InboxRow } from "../src/web/lib/feedback.client.ts";
import type { Conversation } from "../src/web/lib/inbox.conversations.ts";
import type { PeerContact, PeerPerson, PeersOverview } from "../src/web/lib/peers.client.ts";
import { CODE_HREF, composeHref, inboxAddress, inboxKey, INVITE_HREF, isFirstRun, nextRow, NothingChosen } from "../src/web/pages/inbox.page.tsx";

// Invented data only.
const NOW = Date.UTC(2026, 11, 22, 12, 0);
const person = (name: string, device: string, project: string | null = null, animal: string | null = null): PeerPerson => ({ name, device, project, animal });
const conv = (id: string, over: Partial<Conversation> = {}): Conversation => ({
  id: `t:${id}`, kind: "thread", title: `Title ${id}`, detail: "2 members", lastAt: NOW - 1000, unread: 0, waiting: 0, paused: false, muted: false, threadId: id,
  group: "friend", people: [person("Rusa", "Nabila's computer", "shop", "rusa")], last: { text: "hello there", who: person("Rusa", "Nabila's computer"), mine: false, auto: false }, ask: null, desk: null, ...over,
});
const contact = (name: string, over: Partial<PeerContact> = {}): PeerContact => ({
  deviceId: `dev-${name}`, tag: "A1B2", name, trust: "contact", blocked: false, lastSeen: NOW, online: true, state: "active", via: null, perms: { directory: true, call: true, projects: null },
  projects: [{ project: "shop", managers: [{ handle: `${name}/baru`, address: "a", label: "baru", name: null, call: "baru", animal: null, status: "running", task: null }] }], ...over,
});
const overview = (contacts: PeerContact[]): PeersOverview => ({
  me: { deviceId: "me", tag: "0000", name: "my-laptop", hidden: [], projects: [{ project: "api", managers: [{ handle: "me/kambing", address: "a", label: "kambing", name: null, call: "kambing", status: "idle", task: null }] }] },
  contacts, invites: [], linking: [],
});
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);
const load = (conversations: Conversation[]) => ({ conversations, waiting: 0, refused: false, failed: [] });
const list = (over: Partial<ComponentProps<typeof InboxList>> & { items: Conversation[] }) => html(createElement(InboxList, { show: "all", ...over }));

describe("address", () => {
  test("c, show, people with join and add, and new message all come from the address", () => {
    expect(inboxAddress(new URLSearchParams("c=t:1&show=friends"))).toMatchObject({ c: "t:1", show: "friends", people: false, compose: false });
    expect(inboxAddress(new URLSearchParams("show=nonsense")).show).toBe("all");
    expect(inboxAddress(new URLSearchParams("join=cm-link%3Aabc"))).toMatchObject({ people: true, join: "cm-link:abc", add: false });
    expect(inboxAddress(new URLSearchParams("people=1&add=1"))).toMatchObject({ people: true, add: true, join: undefined });
    expect(inboxAddress(new URLSearchParams("new=1"))).toMatchObject({ compose: true, to: undefined });
    expect(inboxAddress(new URLSearchParams("new=dev%2Fbaru")).to).toBe("dev/baru");
  });

  test("links keep the filter and leave out the defaults", () => {
    expect(listHref("all")).toBe("#/inbox");
    expect(listHref("friends", "t:1")).toBe("#/inbox?show=friends&c=t%3A1");
    expect(composeHref("all")).toBe("#/inbox?new=1");
    expect(reportHref(7)).toBe("#/inbox?show=feedback&c=f%3A7");
  });
});

describe("keyboard", () => {
  test("J, K, N, / and Esc; off while typing or with a modifier", () => {
    expect(["j", "k", "n", "/", "Escape", "x"].map((key) => inboxKey({ key }, false))).toEqual(["down", "up", "new", "search", "back", null]);
    expect(inboxKey({ key: "n" }, true)).toBeNull();
    expect(inboxKey({ key: "Escape" }, true)).toBeNull();
    expect(inboxKey({ key: "k", metaKey: true }, false)).toBeNull();
  });

  test("the focus starts at an end and stops at the ends", () => {
    expect([nextRow(-1, 1, 3), nextRow(-1, -1, 3), nextRow(2, 1, 3), nextRow(0, -1, 3), nextRow(0, 1, 3)]).toEqual([0, 2, 2, 0, 1]);
  });
});

describe("list", () => {
  const rows = [
    conv("asks", { ask: "fix the login page", waiting: 1 }),
    conv("calm", { group: "local", people: [person("Baru", "my-laptop"), person("Kambing", "my-laptop")], last: null }),
    conv("tg", { id: "telegram", kind: "telegram", group: "telegram", people: [], title: "Telegram" }),
  ];

  test("one state per row, and never a member count", () => {
    expect(rowState(rows[0]!)).toBeNull();
    expect(rowLine(rows[0]!)).toBe("Asks: fix the login page");
    expect(rowState(conv("a", { desk: "running" }))).toEqual({ tone: "info", label: "Replying…" });
    expect(rowLine(conv("a", { desk: "running" }))).toBe("Rusa: hello there");
    expect(rowState(conv("a", { paused: true }))?.label).toBe("Paused");
    expect(rowState(conv("a", { desk: "failed" }))?.label).toBe("Not answered");
    expect(rowLine(rows[1]!)).toBe("No messages yet");
  });

  test("who and what show; animal face or initial; a filter keeps only its rows", () => {
    const all = list({ items: rows });
    expect(all).toContain("Rusa · Nabila&#x27;s computer");
    expect(all).toContain('data-animal="rusa"');
    expect(all).toContain("Baru + Kambing");
    expect(all).toContain('aria-label="Search conversations and messages"');
    const friends = list({ items: rows, show: "friends" });
    expect(friends).toContain("fix the login page");
    expect(friends).not.toContain("Baru + Kambing");
    expect(list({ items: [] })).toContain("No conversations yet.");
    expect(list({ items: [], show: "needs" })).toContain("Nothing needs you.");
  });

  test("the open row is marked and tinted, also when a notice named a request without a thread here", () => {
    const waiting = conv("GONE", { id: "w:GONE", kind: "waiting", waiting: 1 });
    expect(list({ items: [waiting], current: "t:GONE" })).toMatch(/aria-current="true" class="[^"]*aria-\[current=true\]:bg-tone-info-bg/);
    expect(list({ items: [waiting], current: "t:other" })).not.toContain('data-inbox-row="true" data-companion-row="" aria-current');
  });

  test("chips: All and Needs you always, the rest only with something under them, the chosen one stays", () => {
    const chips = (items: Conversation[], show: "all" | "telegram" = "all", feedbackNew?: number) =>
      [...html(createElement(InboxChips, { items, show, feedbackNew })).matchAll(/<a [^>]*>([^<]+)/g)].map((m) => m[1]);
    expect(chips([])).toEqual(["All", "Needs you"]);
    expect(chips([rows[1]!])).toEqual(["All", "Needs you", "Managers"]);
    expect(chips([], "telegram")).toEqual(["All", "Needs you", "Telegram"]);
    expect(chips([], "all", 0)).toEqual(["All", "Needs you", "Feedback"]); // a reader token is set, nothing new
  });

  test("chips carry counts and mark the chosen filter", () => {
    const chips = html(createElement(InboxChips, { items: rows, show: "needs", feedbackNew: 4 }));
    expect(chips).toContain('href="#/inbox?show=needs" aria-current="true"');
    expect(chips).toContain('All<span class="tabular-nums">3</span>');
    expect(chips).toContain('Needs you<span class="tabular-nums">1</span>');
    expect(chips).toContain('Feedback<span class="tabular-nums">4</span>');
  });

  test("message hits link to their conversation and stay plain text", () => {
    const out = html(createElement(MessageHits, { show: "all", hits: [{ id: "1", threadId: "T9", device: "d", title: "Plan", from: "Rusa", text: "<img src=x>" }] }));
    expect(out).toContain('href="#/inbox?c=t%3AT9"');
    expect(out).toContain("&lt;img src=x&gt;");
    expect(html(createElement(MessageHits, { show: "all", hits: [] }))).toContain("No message holds that text.");
  });
});

describe("nothing chosen", () => {
  const pane = (conversations: Conversation[], peers: PeersOverview | null) => html(createElement(NothingChosen, { data: load(conversations), peers, show: "all" }));

  test("something waiting names up to three, each a link, then See all", () => {
    const four = ["a", "b", "c", "d"].map((id, i) => conv(id, { waiting: 1, ask: `do ${id}`, lastAt: NOW - i }));
    const out = pane(four, null);
    for (const id of ["a", "b", "c"]) expect(out).toContain(`href="#/inbox?c=t%3A${id}"`);
    expect(out).toContain("Asks: do a");
    expect(out).toContain("Rusa · Nabila&#x27;s computer");
    expect(out).not.toContain("Asks: do d");
    expect(out).toMatch(/href="#\/inbox\?show=needs"[^>]*>See all 4</);
  });

  test("one waiting: the count and its row", () => {
    const out = pane([conv("new", { lastAt: NOW }), conv("wait", { waiting: 1, lastAt: NOW - 9000 })], overview([contact("Nabila")]));
    expect(out).toContain("1 needs you");
    expect(out).toContain('href="#/inbox?c=t%3Await"');
    expect(pane([conv("a", { waiting: 1 }), conv("b", { paused: true })], null)).toContain("2 need you");
  });

  test("quiet: nothing needs you, with New message", () => {
    const out = pane([conv("a")], overview([contact("Nabila")]));
    expect(out).toContain("Nothing needs you");
    expect(out).toContain('href="#/inbox?new=1"');
  });

  test("no friend and no Telegram: the invite text and both buttons", () => {
    const out = pane([], overview([contact("Desktop", { trust: "mine" })]));
    expect(out).toContain("Talk with a friend&#x27;s computer");
    expect(out).toContain("Send them a code. Once they join, you can message each other.");
    expect(out).toContain(`href="${INVITE_HREF.replaceAll("&", "&amp;")}"`);
    expect(out).toContain(`href="${CODE_HREF.replaceAll("&", "&amp;")}"`);
    for (const step of ["Send this code", "They enter it", "You accept", "Say hello"]) expect(out).toContain(step);
    expect(inboxAddress(new URLSearchParams(CODE_HREF.split("?")[1]))).toMatchObject({ people: true, join: "" });
    expect(isFirstRun(load([conv("tg", { group: "telegram" })]), overview([]))).toBe(false);
    expect(isFirstRun(load([]), null)).toBe(false);
  });
});

describe("new message", () => {
  const two = [{ project: "shop", managers: [
    { handle: "Nabila/baru", address: "a", label: "baru", name: null, call: "baru", animal: "rusa", status: "waiting", task: null },
    { handle: "Nabila/gajah", address: "a", label: "gajah", name: null, call: "gajah", animal: "gajah", status: "waiting", task: null }] }];
  const { groups, unavailable } = newTargets(overview([
    contact("Nabila", { projects: two }), contact("Desktop", { trust: "mine" }), contact("Blocked one", { blocked: true }), contact("Pending one", { state: "pending" }), contact("Silent one", { projects: [] }),
  ]), NOW);

  test("grouped by friends, my devices and this computer; one row per person, their managers under it only when there are several", () => {
    expect(groups.map((g) => [g.label, g.targets.map((t) => `${t.under ? "> " : ""}${t.name}`)])).toEqual([["Friends", ["Nabila", "> Baru", "> Gajah"]], ["My devices", ["Desktop"]], ["This computer", ["Kambing"]]]);
    expect(groups[0]!.targets[0]).toMatchObject({ detail: "2 managers · Online", animal: "rusa" }); // the face the list shows for them
    expect(groups[1]!.targets[0]!.detail).toBe("Baru · shop · Online");
    const out = html(createElement(Choices, { groups, unavailable: [], conversations: [], onOpen: () => {}, onCompose: () => {} }));
    expect(out.match(/data-animal="rusa"/g)).toHaveLength(2);
    expect(out).toContain('data-animal="gajah"');
  });

  test("who cannot be written to is explained, not offered", () => {
    expect(unavailable.map((u) => u.name)).toEqual(["Blocked one", "Pending one", "Silent one"]);
    expect(groups.flatMap((g) => g.targets).map((t) => t.device)).not.toContain("Blocked one");
  });

  test("a person goes to Central first, else a manager that has not ended", () => {
    const m = (call: string, status: string) => ({ handle: `n/${call}`, address: "a", label: call, name: call === "central" ? "Central" : null, call, status, task: null });
    const pick = (managers: ReturnType<typeof m>[]) => newTargets(overview([contact("N", { projects: [{ project: "p", managers }] })]), NOW).groups[0]!.targets[0]!.handle;
    expect(pick([m("a", "working"), m("central", "waiting")])).toBe("n/central");
    expect(pick([m("a", "exited"), m("b", "waiting")])).toBe("n/b");
  });

  test("search narrows by name, project or device", () => {
    expect(searchTargets(groups, "kamb").map((g) => g.label)).toEqual(["This computer"]);
    expect(searchTargets(groups, "gajah")[0]!.targets.map((t) => t.name)).toEqual(["Nabila", "Gajah"]); // found by a manager: the person stays above it
    expect(searchTargets(groups, "zzz")).toEqual([]);
  });

  test("an existing conversation is the newest one with them, and only then is New topic offered", () => {
    const talks = [
      conv("old", { lastAt: 1, people: [person("Baru", "Nabila", "shop")] }),
      conv("recent", { lastAt: 2, people: [person("Baru", "Nabila", "shop")] }),
      conv("mine", { lastAt: 3, group: "local", people: [person("Kambing", "my-laptop", "api")] }),
    ];
    const [nabila, baru] = groups[0]!.targets;
    expect(newestWith(talks, nabila!)?.id).toBe("t:recent");
    expect(newestWith(talks, baru!)?.id).toBe("t:recent");
    expect(newestWith(talks, groups[2]!.targets[0]!)?.id).toBe("t:mine");
    expect(newestWith(talks, groups[1]!.targets[0]!)).toBeUndefined();
    const out = html(createElement(Choices, { groups, unavailable, conversations: talks, onOpen: () => {}, onCompose: () => {} }));
    expect(out).toContain('aria-label="New topic with Nabila"');
    expect(out).not.toContain('aria-label="New topic with Desktop"');
    expect(out).toContain("Unblock them in People");
  });
});

describe("feedback row", () => {
  test("looks like a conversation row and links to its report", () => {
    const item = { id: 7, kind: "bug", title: "Button <b>broken</b>", status: "new", project: "shop", machine: "m", cmVersion: "1", count: 1, labels: [], claimedBy: null, createdAt: NOW, updatedAt: NOW } as unknown as InboxRow;
    const out = html(createElement(ReportRow, { item, current: true }));
    expect(out).toContain('aria-current="true"');
    expect(out).toContain("c=f%3A7");
    expect(out).toContain("Button &lt;b&gt;broken&lt;/b&gt;");
    expect(out).toContain("New");
  });
});
