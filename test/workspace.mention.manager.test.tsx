import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { menuKey, WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { ContactRows, messageHref } from "../src/web/components/workspace.dock.contacts.tsx";
import { useAttachments } from "../src/web/lib/workspace.attach.ts";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";
import { ManagerTag, MentionText } from "../src/web/components/workspace.mention.chips.tsx";
import { ManagerMenu } from "../src/web/components/workspace.mention.menu.tsx";
import { buildConversations } from "../src/web/lib/inbox.conversations.ts";
import type { PeerContact, PeerManager, PeersOverview, PeerThread } from "../src/web/lib/peers.client.ts";
import { mentionCandidates, mentionSegments } from "../src/web/lib/workspace.mention.ts";
import { atMenu, atQuery, filterChoices, loadPeers, managerAt, managerChoices, mentionInsert, peersChanged, withChoice } from "../src/web/lib/workspace.mention.manager.ts";

// test-only fixtures
const mgr = (call: string, over: Partial<PeerManager> = {}): PeerManager =>
  ({ handle: `h/${call}`, address: call, label: call, name: null, call, status: "idle", task: null, callAddress: `${call}@tracea.office-nabila`, ...over });
const contact = (over: Partial<PeerContact> = {}): PeerContact => ({
  deviceId: "d1", tag: "A1B2", name: "office-nabila", trust: "contact", blocked: false, lastSeen: 1, online: true, state: "active", via: null,
  perms: { directory: true, call: false, projects: null }, projects: [{ project: "tracea", managers: [mgr("peacock")] }], ...over,
});
const overview: PeersOverview = {
  me: { deviceId: "me", tag: "ME", name: "studio", hidden: [], projects: [
    { project: "here", managers: [mgr("otter", { label: "here 2", callAddress: "otter@here.studio" })] },
    { project: "shop", managers: [mgr("rusa", { label: "shop", callAddress: null }), mgr("gone", { status: "exited" })] },
  ] },
  contacts: [contact(), contact({ deviceId: "d2", name: "blocked-pc", blocked: true }), contact({ deviceId: "d3", name: "pending-pc", state: "pending" })],
  invites: [], linking: [],
};

describe("manager mentions", () => {
  test("inserts the call address; without one, name and project as words", () => {
    expect(mentionInsert(mgr("peacock"), "tracea")).toBe("@peacock@tracea.office-nabila ");
    expect(mentionInsert(mgr("rusa", { callAddress: null }), "shop")).toBe("Rusa (shop) ");
  });
  test("offers accepted contacts and this computer's other projects, running managers only", () => {
    expect(managerChoices(overview, "studio · here 2").map((c) => [c.name, c.project, c.device])).toEqual([["Peacock", "tracea", "office-nabila"], ["Rusa", "shop", "studio"]]);
  });
  test("a device whose list has not come, or that has not answered, is a status line and not an option; blocked, pending and empty ones are absent", () => {
    const none = (over: Partial<PeerContact>) => contact({ projects: [], listed: false, ...over });
    const o: PeersOverview = { ...overview, contacts: [
      none({ deviceId: "new", name: "macbook-air", online: false, lastSeen: null }), none({ deviceId: "off", name: "old-mac", online: false }),
      none({ deviceId: "q", name: "quiet-pc", heard: false }),
      none({ deviceId: "b", name: "b", blocked: true, heard: false }), none({ deviceId: "p", name: "p", state: "pending", heard: false }), none({ deviceId: "e", name: "e", listed: true }),
    ] };
    const menu = atMenu(o, undefined, "");
    expect(menu.items.map((c) => c.name)).toEqual(["Otter", "Rusa"]);
    expect(menu.lines).toEqual(["macbook-air: getting its managers…", "old-mac: offline: its managers show when it is back", "quiet-pc has not answered yet"]);
    expect(atMenu(o, undefined, "quiet")).toEqual({ groups: [], items: [], lines: ["quiet-pc has not answered yet"] });
    const out = renderToStaticMarkup(createElement(ManagerMenu, { listId: "l", ...menu, active: 0, onPick: () => {}, onHover: () => {} }));
    expect(out.match(/role="option"/g)).toHaveLength(2);
    expect(out).toMatch(/role="status".*>macbook-air: getting its managers…<.*>quiet-pc has not answered yet</s);
    expect(out).toMatch(/max-sm:min-h-11[^>]*><span class="truncate">macbook-air/);
  });
  test("the open chat's project comes first, on any device, then online devices, then the rest, each in its own order", () => {
    const on = (name: string, online: boolean, ...projects: [string, string][]) =>
      contact({ deviceId: name, name, online, projects: projects.map(([project, call]) => ({ project, managers: [mgr(call)] })) });
    const o: PeersOverview = { ...overview, contacts: [on("away", false, ["x", "ant"], ["here", "bee"]), on("up", true, ["x", "cat"], ["y", "dog"])] };
    expect(managerChoices(o, "studio · here 2").map((c) => c.name)).toEqual(["Bee", "Cat", "Dog", "Rusa", "Ant"]);
    expect(managerChoices(o).map((c) => c.name)).toEqual(["Cat", "Dog", "Otter", "Rusa", "Ant", "Bee"]);
  });
  test("text that matches nobody gets one quiet line, without options", () => {
    const menu = atMenu(overview, undefined, "Makefile");
    expect(menu).toEqual({ groups: [], items: [], lines: ["Nobody by that name"] });
    const out = renderToStaticMarkup(createElement(ManagerMenu, { listId: "l", ...menu, active: 0, onPick: () => {}, onHover: () => {} }));
    expect(out).toContain("Nobody by that name");
    expect(out).not.toContain('role="option"');
  });
  test("a line with no options takes Esc only; Enter, Tab and arrows stay the box's", () => {
    for (const key of ["Enter", "Tab", "ArrowDown", "ArrowUp"]) expect(menuKey(key, 0, 0, true)).toBeNull();
    expect(menuKey("Escape", 0, 0, true)).toEqual({ do: "close" });
    expect(menuKey("Escape", 0, 0, false)).toBeNull();
    expect(menuKey("Enter", 5, 2, true)).toEqual({ do: "pick", index: 1 });
    expect(menuKey("ArrowDown", 0, 2, true)).toEqual({ do: "move", index: 1 });
  });
  test("opening the menu reads the list again, though the kept one is still young", async () => {
    const real = globalThis.fetch;
    let reads = 0;
    globalThis.fetch = (async (url: string) => {
      if (String(url).endsWith("/api/session")) return Response.json({ write: true, token: "t" }); // test-only token
      reads++;
      return Response.json(overview);
    }) as unknown as typeof fetch;
    try {
      peersChanged("fresh-start");
      await loadPeers();
      await loadPeers();
      await loadPeers(true);
      await loadPeers();
      expect(reads).toBe(2);
    } finally {
      peersChanged("fresh-end");
      globalThis.fetch = real;
    }
  });
  test("a changed list drops the kept answer once per change, so what is open reads it again", async () => {
    const real = globalThis.fetch;
    let reads = 0;
    globalThis.fetch = (async (url: string) => {
      if (String(url).endsWith("/api/session")) return Response.json({ write: true, token: "t" }); // test-only token
      reads++;
      return Response.json(overview);
    }) as unknown as typeof fetch;
    try {
      peersChanged("start");
      for (const id of [null, null, "c1", "c1", "c2"]) { if (id) peersChanged(id); await loadPeers(); }
      expect(reads).toBe(3);
    } finally {
      peersChanged("end");
      globalThis.fetch = real;
    }
  });
  test("an @ that starts a word opens it; an e-mail, a word or a file path does not", () => {
    expect(atQuery("@")).toBe("");
    expect(atQuery("ask @pea")).toBe("pea");
    for (const text of ["a@b", "sari@acme.co", "see @src/x.ts", "@pea done", "plain"]) expect(atQuery(text)).toBeNull();
  });
  test("filters by name, project and device, and a pick replaces the typed word", () => {
    const all = managerChoices(overview);
    expect(filterChoices(all, "PEA").map((c) => c.name)).toEqual(["Peacock"]);
    expect(filterChoices(all, "shop").map((c) => c.name)).toEqual(["Rusa"]);
    expect(filterChoices(all, "nabila").map((c) => c.name)).toEqual(["Peacock"]);
    expect(filterChoices(all, "Makefile")).toEqual([]);
    expect(withChoice("ask @pea", filterChoices(all, "pea")[0]!)).toBe("ask @peacock@tracea.office-nabila ");
  });
  const render = (menu: ReturnType<typeof atMenu>, active = 0) => renderToStaticMarkup(createElement(ManagerMenu, { listId: "l", groups: menu.groups, lines: menu.lines, active, onPick: () => {}, onHover: () => {} }));
  const HOUR = 3_600_000;
  const many = (project: string, calls: string[], over: Partial<PeerManager> = {}) => ({ project, managers: calls.map((c) => mgr(c, over)) });
  const grouped: PeersOverview = { ...overview, me: { ...overview.me, projects: [many("here", ["otter"], { label: "here 2" })] }, contacts: [
    contact({ deviceId: "old", name: "old-mac", online: false, lastSeen: 7 * HOUR, projects: [many("here", ["ant"])] }),
    contact({ deviceId: "air", name: "air", projects: [{ project: "tmpl", managers: [mgr("a"), mgr("b", { status: "working", task: "Fix the login" }), mgr("c", { status: "needs_you" }), mgr("d", { status: "suspended" }), mgr("e"), mgr("f"), mgr("g"), mgr("h")] }] }),
  ] };
  const open = (query = "") => atMenu(grouped, "studio · here 2", query, 10 * HOUR);

  test("one group per project on a device, with one header; rows carry face, name, task and state only", () => {
    const menu = open();
    expect(menu.groups.map((g) => [g.project, g.device, g.presence, g.online])).toEqual([["here", "old-mac", "Seen 3h ago", false], ["tmpl", "air", "Online", true]]);
    const out = render(menu);
    expect(out).toContain("Mention a manager");
    expect(out.match(/role="group"/g)).toHaveLength(2);
    expect(out).toMatch(/role="group" aria-labelledby="l-group-1".*id="l-group-1"[^>]*>.*tmpl.*air.*Online/s);
    expect(out.match(/>tmpl</g)).toHaveLength(1);
    expect(out.match(/>air</g)).toHaveLength(1);
    expect(out).toMatch(/>B<\/span>.*Fix the login.*>Working<\/span>/s);
    expect(out).toContain(">Needs you<");
    expect(out).toContain(">Sleeping<");
  });
  test("this computer's group says so", () => {
    const menu = atMenu(overview, undefined, "");
    expect(menu.groups.find((g) => g.project === "shop")?.presence).toBe("This computer");
    expect(render(menu)).toContain("This computer");
  });
  test("working comes first in its group; five show and the others are counted in a line that is no option", () => {
    const menu = open();
    expect(menu.items.map((c) => c.name)).toEqual(["Ant", "B", "A", "C", "D", "E"]);
    expect(menu.groups[1]!.more).toBe(3);
    const out = render(menu);
    expect(out).toContain("3 more: type a name");
    expect(out.match(/role="option"/g)).toHaveLength(6);
  });
  test("a typed query shows every match, by name, project, device or task, and drops empty groups", () => {
    const all = open("tmpl");
    expect(all.items).toHaveLength(8);
    expect(all.groups.map((g) => [g.project, g.more])).toEqual([["tmpl", 0]]);
    expect(open("login").items.map((c) => c.name)).toEqual(["B"]);
  });
  test("more than eight managers are all listed", () => {
    const o: PeersOverview = { ...overview, me: { ...overview.me, projects: [] }, contacts: [contact({ projects: ["p", "q", "r"].map((p) => many(p, [`${p}1`, `${p}2`, `${p}3`, `${p}4`])) })] };
    expect(atMenu(o, undefined, "").items).toHaveLength(12);
  });
  test("arrows go over rows only, across groups, and each index is the row drawn there", () => {
    const menu = open();
    let active = 0;
    for (let i = 1; i < menu.items.length; i++) active = (menuKey("ArrowDown", active, menu.items.length, true) as { index: number }).index;
    expect(active).toBe(5);
    expect(menuKey("ArrowDown", active, menu.items.length, true)).toEqual({ do: "move", index: 0 });
    const rows = [...render(menu, 1).matchAll(/<li id="l-opt-(\d)" role="option" aria-selected="(\w+)".*?<\/li>/gs)];
    expect(rows.map((r) => r[1])).toEqual(["0", "1", "2", "3", "4", "5"]);
    expect(rows.filter((r) => r[2] === "true").map((r) => r[1])).toEqual(["1"]);
    expect(rows[1]![0]).toContain(">B<");
  });
  test("direction marks in names, projects and tasks are written out", () => {
    const o: PeersOverview = { ...overview, me: { ...overview.me, projects: [] }, contacts: [contact({ name: "pc‮", projects: [many("pr‮", ["x"], { task: "t‮k" })] })] };
    const out = render(atMenu(o, undefined, ""));
    expect(out).not.toContain("‮");
    for (const seen of ["t⟨U+202E⟩k", "pr⟨U+202E⟩", "pc⟨U+202E⟩"]) expect(out).toContain(seen);
  });
  test("a sent address is a manager, never a file; files stay files", () => {
    const text = "ask @peacock@tracea.office-nabila. see @src/x.ts";
    expect(mentionSegments(text).map((s) => s.kind)).toEqual(["text", "manager", "text", "mention"]);
    expect(mentionCandidates(text)).toEqual([]);
  });
  test("a known address reads as @Peacock with project and device; an unknown one stays as written", () => {
    const address = "peacock@tracea.office-nabila";
    const who = managerAt(overview, address);
    expect(who).toEqual({ name: "Peacock", project: "tracea", device: "office-nabila" });
    expect(renderToStaticMarkup(createElement(ManagerTag, { address, who }))).toBe('<span title="tracea · office-nabila" class="font-medium">@Peacock</span>');
    expect(managerAt(overview, "peacock@tracea.elsewhere")).toBeNull();
    expect(renderToStaticMarkup(createElement(MentionText, { text: `@${address}` }))).toBe(`@${address}`);
  });
  test("Message opens the newest conversation with that manager, else a new message with it chosen", () => {
    const thread = (id: string, lastAt: number, name: string): PeerThread => ({ id, title: id, members: 2, paused: false, unread: 0, lastAt, kind: "friend", people: [{ name, animal: null, device: "office-nabila", project: "tracea" }] });
    const conversations = buildConversations({ threads: [thread("old", 1, "Peacock"), thread("new", 2, "Peacock"), thread("other", 3, "Rusa")], waiting: [], telegram: null });
    expect(messageHref("office-nabila", mgr("peacock"), "tracea", conversations)).toBe("#/inbox?c=t%3Anew");
    expect(messageHref("office-nabila", mgr("peacock"), "tracea", [])).toBe("#/inbox?new=h%2Fpeacock");
  });
  test("the message box keeps its group name and its flex layout as separate classes", () => {
    const Box = () => createElement(WorkspaceComposer, { onSend: () => {}, working: false, onStop: () => {}, onNewChat: () => {}, meta: EMPTY_META, attach: useAttachments(undefined), placeholder: "Say" });
    const classes = renderToStaticMarkup(createElement(Box)).match(/class="(group\/composer[^"]*)"/)![1]!.split(" ");
    expect(classes).toContain("group/composer");
    expect(classes).toContain("flex");
    expect(classes).toContain("flex-col");
  });
  test("the @ button is there only with an open chat, and never for a blocked contact", () => {
    const rows = (canMention: boolean, c = contact()) => renderToStaticMarkup(createElement(ContactRows, { contacts: [c], canMention, busy: false, openId: null, onOpen: () => {}, onAct: () => {} }));
    expect(rows(true)).toMatch(/<button[^>]*title="Mention in chat"[^>]*aria-label="Mention Peacock in chat"[^>]*max-sm:size-11/);
    expect(rows(false)).not.toContain("Mention");
    expect(rows(true, contact({ blocked: true }))).not.toContain("Mention");
  });
});
