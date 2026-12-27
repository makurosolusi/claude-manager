import { describe, expect, test } from "bun:test";
import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReportRow, reportHref } from "../src/web/components/inbox.feedback.tsx";
import { InboxChips, InboxList, listHref, MessageHits, rowLine, rowState } from "../src/web/components/inbox.list.tsx";
import { Choices, newestWith, newTargets, searchTargets } from "../src/web/components/inbox.new.tsx";
import type { InboxRow } from "../src/web/lib/feedback.client.ts";
import type { Conversation } from "../src/web/lib/inbox.conversations.ts";
import type { PeerContact, PeerPerson, PeersOverview } from "../src/web/lib/peers.client.ts";
import { CODE_HREF, composeHref, headerIsSecondary, inboxAddress, inboxKey, INVITE_HREF, isFirstRun, newMessageHref, nextRow, NothingChosen } from "../src/web/pages/inbox.page.tsx";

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
    expect(all).toContain("Baru and Kambing");
    expect(all).toContain('aria-label="Search conversations and messages"');
    const friends = list({ items: rows, show: "friends" });
    expect(friends).toContain("fix the login page");
    expect(friends).not.toContain("Baru and Kambing");
    expect(list({ items: [] })).toContain("No conversations yet.");
    expect(list({ items: [], show: "needs" })).toContain("Nothing needs you.");
  });

  test("the open row is marked and tinted, also when a notice named a request without a thread here", () => {
    const waiting = conv("GONE", { id: "w:GONE", kind: "waiting", waiting: 1 });
    expect(list({ items: [waiting], current: "t:GONE" })).toMatch(/aria-current="true" class="[^"]*aria-\[current=true\]:bg-tone-info-bg/);
    expect(list({ items: [waiting], current: "t:other" })).not.toContain('data-inbox-row="true" data-companion-row="" aria-current');
  });

  test("chips: only those with something under them, none with nothing to filter, the chosen one stays", () => {
    const chips = (items: Conversation[], show: "all" | "telegram" = "all", feedbackNew?: number) =>
      [...html(createElement(InboxChips, { items, show, feedbackNew })).matchAll(/<button [^>]*>([^<]+)/g)].map((m) => m[1]);
    expect(chips([])).toEqual([]);
    expect(chips([rows[1]!])).toEqual(["All", "Needs you", "Managers"]);
    expect(chips([], "telegram")).toEqual(["All", "Needs you", "Telegram"]);
    expect(chips([], "all", 0)).toEqual(["All", "Needs you", "Feedback"]); // a reader token is set, nothing new
  });

  test("chips carry counts and mark the chosen filter", () => {
    const chips = html(createElement(InboxChips, { items: rows, show: "needs", feedbackNew: 4 }));
    expect(chips).toMatch(/aria-pressed="true"[^>]*>Needs you</);
    expect(chips).toContain('All<span class="tabular-nums">3</span>');
    expect(chips).toContain('Needs you<span class="tabular-nums">1</span>');
    expect(chips).toContain('Feedback<span class="tabular-nums">4</span>');
  });

  test("the headings carry their icon; without anything to answer there is no heading", () => {
    const both = list({ items: rows });
    expect(both).toMatch(/<h2[^>]*><svg[^>]*lucide-circle-(help|question-mark)[^>]*aria-hidden="true"/);
    expect(both).toMatch(/<h2[^>]*><svg[^>]*lucide-clock[^>]*>.*?<\/svg>Recent<\/h2>/);
    expect(list({ items: rows.filter((c) => !c.waiting && !c.ask && !c.unread) })).not.toContain("<h2");
    expect(html(createElement(MessageHits, { show: "all", hits: [] }))).toMatch(/<h2[^>]*><svg[^>]*lucide-search/);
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
    expect(out).toContain("Send someone a code. Once they join, you can write to each other.");
    expect(out).toContain(">Connect someone</a>");
    expect(out).toContain(`href="${INVITE_HREF.replaceAll("&", "&amp;")}"`);
    expect(out).toContain(`href="${CODE_HREF.replaceAll("&", "&amp;")}"`);
    for (const gone of ["You accept", "They enter it", "<ol"]) expect(out).not.toContain(gone);
    expect(inboxAddress(new URLSearchParams(CODE_HREF.split("?")[1]))).toMatchObject({ people: true, join: "" });
    expect(isFirstRun(load([conv("tg", { group: "telegram" })]), overview([]))).toBe(false);
    expect(isFirstRun(load([]), null)).toBe(false);
  });
});

describe("nobody connected", () => {
  const empty = (): PeersOverview => ({ ...overview([]), me: { ...overview([]).me, projects: [] } });

  test("New message leads to the connect step only while it would have nothing to show", () => {
    expect(newMessageHref(empty(), "all")).toBe(INVITE_HREF);
    expect(newMessageHref(null, "all")).toBe("#/inbox?new=1");
    expect(newMessageHref(overview([]), "all")).toBe("#/inbox?new=1"); // an own manager can be written to
    expect(newMessageHref(overview([contact("Nabila")]), "friends")).toBe("#/inbox?show=friends&new=1");
    expect(newMessageHref({ ...empty(), contacts: [contact("Nabila", { state: "pending" })] }, "all")).toBe("#/inbox?new=1"); // it says why
    const pane = html(createElement(NothingChosen, { data: load([conv("a", { group: "local" })]), peers: { ...empty(), contacts: [contact("Nabila")] }, show: "all" }));
    expect(pane).toContain('href="#/inbox?new=1"');
  });

  test("one main button: the header steps back while the first-run card is shown", () => {
    expect(headerIsSecondary(load([]), empty())).toBe(true);
    expect(headerIsSecondary(load([]), overview([contact("Nabila")]))).toBe(false);
    expect(headerIsSecondary(load([conv("w", { group: "local", waiting: 1 })]), empty())).toBe(false);
    expect(headerIsSecondary(null, empty())).toBe(false);
  });
});

describe("new message", () => {
  const two = [{ project: "shop", managers: [
    { handle: "Nabila/baru", address: "a", label: "baru", name: null, call: "baru", animal: "rusa", status: "waiting", task: null },
    { handle: "Nabila/gajah", address: "a", label: "gajah", name: null, call: "gajah", animal: "gajah", status: "waiting", task: null }] }];
  const { groups, unavailable } = newTargets(overview([
    contact("Nabila", { projects: two }), contact("Desktop", { trust: "mine" }), contact("Blocked one", { blocked: true }), contact("Pending one", { state: "pending" }), contact("Silent one", { projects: [] }),
  ]), NOW);

  const choices = (conversations: Conversation[] = []) => html(createElement(Choices, { groups, unavailable, conversations, onPerson: () => {}, onOpen: () => {}, onCompose: () => {} }));

  test("people first, managers or not; then their managers, then your own", () => {
    expect(groups.map((g) => [g.label, g.targets.map((t) => t.name)])).toEqual([
      ["People", ["Nabila", "Silent one"]], ["My devices", ["Desktop"]], ["Their managers", ["Baru", "Gajah"]], ["My managers", ["Kambing", "Baru"]],
    ]);
    const [nabila, silent] = groups[0]!.targets;
    expect(nabila).toMatchObject({ person: "dev-Nabila", detail: "Online" });
    expect(nabila!.handle).toBeUndefined(); // writing to a person never goes to a manager
    expect(silent!.detail).toBe("You can write to Silent one. They share no managers yet.");
    expect(groups[2]!.targets[0]).toMatchObject({ handle: "Nabila/baru", detail: "shop · Nabila" });
    expect(groups[3]!.targets.map((t) => t.detail)).toEqual(["api", "shop · Desktop"]);
    const out = choices();
    expect(out).toContain('data-people-face=""');
    for (const animal of ["rusa", "gajah"]) expect(out.match(new RegExp(`data-animal="${animal}"`, "g"))).toHaveLength(1);
    expect(out).not.toContain("disabled");
  });

  test("offline and not answered yet are still people to write to, and say so", () => {
    const [people] = newTargets(overview([contact("Off", { online: false, lastSeen: NOW - 5 * 60_000 }), contact("Quiet", { online: false, heard: false })]), NOW).groups;
    expect(people!.targets.map((t) => t.detail)).toEqual(["Seen 5m ago", "Quiet has not answered yet. You can write: your messages are kept."]);
  });

  test("only blocked and not accepted people can't be written to: each with the reason and the way to People", () => {
    expect(unavailable.map((u) => u.name)).toEqual(["Blocked one", "Pending one"]);
    expect(groups.flatMap((g) => g.targets).map((t) => t.device)).not.toContain("Blocked one");
    const out = choices();
    expect(out).toContain("Blocked. Nothing they write reaches you.");
    expect(out).toContain("joined with your code. Accept, then you can write to each other.");
    expect(out.match(/href="#\/inbox\?people=1"/g)).toHaveLength(2);
  });

  test("search narrows by name, project or device", () => {
    expect(searchTargets(groups, "kamb").map((g) => g.label)).toEqual(["My managers"]);
    expect(searchTargets(groups, "gajah").map((g) => [g.label, g.targets.map((t) => t.name)])).toEqual([["Their managers", ["Gajah"]]]);
    expect(searchTargets(groups, "nabila").map((g) => [g.label, g.targets.length])).toEqual([["People", 1], ["Their managers", 2]]);
    expect(searchTargets(groups, "zzz")).toEqual([]);
  });

  test("an existing conversation is the newest one with them, and only then is New topic offered", () => {
    const talks = [
      conv("old", { lastAt: 1, people: [person("Baru", "Nabila", "shop")] }),
      conv("recent", { lastAt: 2, people: [person("Baru", "Nabila", "shop")] }),
      conv("mine", { lastAt: 3, group: "local", people: [person("Kambing", "my-laptop", "api")] }),
    ];
    const [baru, gajah] = groups[2]!.targets;
    expect(newestWith(talks, baru!)?.id).toBe("t:recent");
    expect(newestWith(talks, groups[3]!.targets[0]!)?.id).toBe("t:mine");
    expect(newestWith(talks, gajah!)).toBeUndefined();
    const out = choices(talks);
    expect(out.match(/aria-label="New topic with [^"]+"/g)).toEqual(['aria-label="New topic with Baru"', 'aria-label="New topic with Kambing"']);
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
