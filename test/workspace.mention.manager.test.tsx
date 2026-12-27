import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { menuKey } from "../src/web/components/workspace.composer.lists.tsx";
import { WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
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
    expect(managerChoices(overview, "studio · here 2").map((c) => [c.name, c.project, c.device])).toEqual([["Rusa", "shop", "This computer"], ["Peacock", "tracea", "office-nabila"]]);
  });
  test("a device whose list has not come, or that has not answered, is a section with the reason and no option; blocked, pending and empty ones are absent", () => {
    const none = (over: Partial<PeerContact>) => contact({ projects: [], listed: false, ...over });
    const o: PeersOverview = { ...overview, contacts: [
      none({ deviceId: "new", name: "macbook-air", online: false, lastSeen: null }), none({ deviceId: "off", name: "old-mac", online: false }),
      none({ deviceId: "q", name: "quiet-pc", heard: false }),
      none({ deviceId: "b", name: "b", blocked: true, heard: false }), none({ deviceId: "p", name: "p", state: "pending", heard: false }), none({ deviceId: "e", name: "e", listed: true }),
    ] };
    const menu = atMenu(o, undefined, "");
    expect(menu.items.map((c) => c.name)).toEqual(["Otter", "Rusa"]);
    expect(menu.groups.map((g) => [g.device, g.waiting])).toEqual([
      ["This computer", null], ["quiet-pc", "Has not answered yet"], ["macbook-air", "Getting its managers…"], ["old-mac", "Offline: its managers show when it is back"],
    ]);
    expect(menu.lines).toEqual([]);
    const quiet = atMenu(o, undefined, "quiet");
    expect([quiet.groups.map((g) => g.device), quiet.items, quiet.lines]).toEqual([["quiet-pc"], [], []]);
    const out = renderToStaticMarkup(createElement(ManagerMenu, { listId: "l", ...menu, active: 0, onPick: () => {}, onHover: () => {} }));
    expect(out.match(/role="option"/g)).toHaveLength(2);
    expect(out).toMatch(/>quiet-pc<.*role="status"[^>]*>Has not answered yet<.*>macbook-air<.*role="status"[^>]*>Getting its managers…</s);
  });
  test("devices: the one with the open chat's project, then online ones with this computer first, then the rest; that project leads inside", () => {
    const on = (name: string, online: boolean, ...projects: [string, string][]) =>
      contact({ deviceId: name, name, online, projects: projects.map(([project, call]) => ({ project, managers: [mgr(call)] })) });
    const o: PeersOverview = { ...overview, contacts: [on("away", false, ["x", "ant"], ["here", "bee"]), on("up", true, ["x", "cat"], ["y", "dog"])] };
    expect(managerChoices(o, "studio · here 2").map((c) => c.name)).toEqual(["Bee", "Ant", "Rusa", "Cat", "Dog"]);
    expect(managerChoices(o).map((c) => c.name)).toEqual(["Otter", "Rusa", "Cat", "Dog", "Ant", "Bee"]);
  });
  test("text that matches nobody gets one quiet line, without options", () => {
    const menu = atMenu(overview, undefined, "Makefile");
    expect(menu).toEqual({ groups: [], items: [], lines: ["Nothing by that name"] });
    const out = renderToStaticMarkup(createElement(ManagerMenu, { listId: "l", ...menu, active: 0, onPick: () => {}, onHover: () => {} }));
    expect(out).toContain("Nothing by that name");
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
  test("an @ that starts a word opens it; a file path too; an e-mail, a full address or a word does not", () => {
    expect(atQuery("@")).toBe("");
    expect(atQuery("ask @pea")).toBe("pea");
    expect(atQuery("see @src/x.ts")).toBe("src/x.ts");
    for (const text of ["a@b", "sari@acme.co", "@peacock@tracea.office", "@pea done", "plain"]) expect(atQuery(text)).toBeNull();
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

  const tree = (menu: ReturnType<typeof atMenu>) => menu.groups.map((g) => [g.device, g.projects.map((p) => [p.project, p.items.map((c) => c.name), p.more])]);

  test("one section per device, then its projects, then their managers; no device twice", () => {
    const o: PeersOverview = { ...overview, me: { ...overview.me, projects: [many("shop", ["rusa"])] }, contacts: [
      contact({ deviceId: "air", name: "air", projects: [many("tmpl", ["a"]), many("web", ["b"])] }),
    ] };
    const menu = atMenu(o, undefined, "");
    expect(tree(menu)).toEqual([["This computer", [["shop", ["Rusa"], 0]]], ["air", [["tmpl", ["A"], 0], ["web", ["B"], 0]]]]);
    expect(menu.groups.map((g) => [g.trust, g.presence])).toEqual([[null, null], ["Friend", "Online"]]);
    const out = render(menu);
    // Computer and project headings carry their picture; a long name is cut, the picture whole.
    expect(out).toMatch(/<svg[^>]*lucide-laptop[^>]*size-3 shrink-0[^>]*>(?:(?!<\/svg>).)*<\/svg><span class="min-w-0 truncate">air<\/span>/s);
    expect(out).toMatch(/<svg[^>]*lucide-folder-git-?2[^>]*size-3 shrink-0[^>]*>(?:(?!<\/svg>).)*<\/svg><span class="min-w-0 truncate">tmpl<\/span>/s);
    expect(out).toContain("Mention a manager");
    expect(out.match(/>air</g)).toHaveLength(1);
    expect(out.match(/role="group"/g)).toHaveLength(5);
    expect(out.match(/data-people-face=""/g)).toHaveLength(2);
    expect(out).toMatch(/role="group" aria-labelledby="l-device-1".*id="l-device-1".*>air<.*>Friend<.*>Online<.*role="group" aria-labelledby="l-project-1-0".*id="l-project-1-0".*>tmpl<.*role="option".*aria-labelledby="l-project-1-1".*>web</s);
  });
  test("this computer is a section named so; an own device says it is yours", () => {
    const menu = atMenu({ ...overview, contacts: [contact({ trust: "mine" })] }, undefined, "");
    expect(menu.groups.map((g) => [g.device, g.trust, g.presence])).toEqual([["This computer", null, null], ["office-nabila", "Your device", "Online"]]);
    expect(render(menu)).toContain(">This computer<");
  });
  test("working projects and managers lead; the open chat's project comes before them; five show and the others are counted", () => {
    expect(tree(open())).toEqual([["old-mac", [["here", ["Ant"], 0]]], ["air", [["tmpl", ["B", "A", "C", "D", "E"], 3]]]]);
    const o: PeersOverview = { ...overview, me: { ...overview.me, projects: [] }, contacts: [contact({ projects: [many("idle", ["i"]), many("busy", ["w"], { status: "working" }), many("here", ["h"])] })] };
    const projects = (from: PeersOverview, label?: string) => atMenu(from, label, "").groups[0]!.projects.map((p) => p.project);
    expect(projects(o)).toEqual(["busy", "idle", "here"]);
    expect(projects({ ...o, me: { ...o.me, projects: [many("here", ["otter"], { label: "here 2" })] } }, "studio · here 2")).toEqual(["here", "busy", "idle"]);
    const out = render(open());
    expect(out).toContain("3 more: type a name");
    expect(out).toContain(">Needs you<");
    expect(out).toContain(">Sleeping<");
    expect(out.match(/role="option"/g)).toHaveLength(6);
  });
  test("a typed query shows every match; a device or project name shows all under it; empty ones vanish", () => {
    expect(tree(open("tmpl"))).toEqual([["air", [["tmpl", ["B", "A", "C", "D", "E", "F", "G", "H"], 0]]]]);
    expect(open("air").items).toHaveLength(8);
    expect(tree(open("old-mac"))).toEqual([["old-mac", [["here", ["Ant"], 0]]]]);
    expect(tree(open("login"))).toEqual([["air", [["tmpl", ["B"], 0]]]]);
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
    expect(menu.items.map((c) => c.name)).toEqual(["Ant", "B", "A", "C", "D", "E"]);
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
    const rows = (canMention: boolean, c = contact()) => renderToStaticMarkup(createElement(ContactRows, { contacts: [c], canMention, now: 2, busy: false, onAct: () => {} }));
    expect(rows(true)).toMatch(/<button[^>]*title="Mention in chat"[^>]*aria-label="Mention Peacock in chat"/);
    const at = /<button[^>]*aria-label="Mention Peacock in chat"[^>]*>/.exec(rows(true))![0];
    expect(at).toContain("max-sm:after:absolute max-sm:after:inset-[min(0px,calc((100%-2.75rem)/2))]"); // 44 px for a finger
    expect(rows(false)).not.toContain("Mention");
    expect(rows(true, contact({ blocked: true }))).not.toContain("Mention");
  });
});
