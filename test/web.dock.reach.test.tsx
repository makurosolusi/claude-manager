import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { ReachList } from "../src/web/components/workspace.dock.reach.tsx";
import { peopleFacts } from "../src/web/components/workspace.dock.people.tsx";
import { DeviceName } from "../src/web/components/name.mark.tsx";
import { readManagers } from "../src/web/lib/managers.list.shared.ts";
import { getManagerRows, subscribeManagerRows } from "../src/web/lib/managers.list.store.ts";
import { placeOf } from "../src/web/lib/workspace.dock.rule.ts";
import type { PeerContact, PeerManager, PeersOverview } from "../src/web/lib/peers.client.ts";
import { ownRows, reachRows } from "../src/web/lib/workspace.dock.reach.ts";
import { listedManagers } from "../src/web/lib/workspace.sidebar.managers.ts";
import { buildSidebar, NO_FILTERS, type ModelInput } from "../src/web/lib/workspace.sidebar.model.ts";
import { emptySidebar } from "../src/web/lib/workspace.sidebar.ops.ts";
import { revealed, rowsOf } from "../src/web/lib/workspace.sidebar.reveal.ts";
import { chatsKey, TEMP_OPEN } from "../src/web/lib/workspace.sidebar.pane.ts";
import { DEFAULT_PREFS } from "../src/web/lib/workspace.sidebar.use.ts";
import { chatTitle } from "../src/web/lib/workspace.use.ts";

// T-1146: the People card is always there and names every manager that can be reached, on this computer and on the linked ones.

// test-only fixtures
const NOW = 1_800_000_000_000;
const mgr = (device: string, name: string, status = "idle"): PeerManager => ({ handle: `${device}/${name}`, address: name, label: name, name: null, call: name, animal: "koala", callAddress: `${name}@p.${device}`, status, task: null });
const contact = (name: string, managers: PeerManager[], over: Partial<PeerContact> = {}): PeerContact => ({
  deviceId: name, tag: "A1B2", name, trust: "mine", blocked: false, lastSeen: NOW - 3 * 3_600_000, online: true, state: "active", via: null, perms: { directory: true, call: true, projects: null },
  projects: managers.length ? [{ project: "shop", managers }] : [], ...over,
});
const overview = (contacts: PeerContact[], mine: PeerManager[] = []): PeersOverview => ({ me: { deviceId: "me", tag: "0", name: "Mac", hidden: [], projects: mine.length ? [{ project: "api", managers: mine }] : [] }, contacts, invites: [], linking: [] });
const row = (name: string, over: object = {}): ManagerRow => ({ id: `id-${name}`, label: `api · ${name}`, cwd: "/p/api", title: `Chat of ${name}`, callName: name, animal: "koala", agent: "manager", status: "waiting", exit: null, createdAt: "", lastEventAt: null, ...over }) as unknown as ManagerRow;
const project = (id: string) => ({ id, name: id.split("/").pop()!, path_display: id });
const sidebar = (managers: ManagerRow[], over: Partial<ModelInput> = {}) => buildSidebar({ roots: [project("/p/api")], doc: emptySidebar(), managers, titleOf: chatTitle, git: {}, sort: "manual", filters: NO_FILTERS, query: "", now: NOW, ...over });
const own = (managers: ManagerRow[], over?: Partial<ModelInput>) => ownRows(sidebar(managers, over), managers, NOW);
const names = (o: PeersOverview, local: ManagerRow[] = []) => [...own(local), ...reachRows(o, NOW)].map((r) => `${r.choice.name}: ${r.words}`);
const list = (o: PeersOverview, local: ManagerRow[] = [], canMention = true) => renderToStaticMarkup(createElement(ReachList, { peers: o, own: own(local), now: NOW, canMention, conversations: [] }));
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
afterEach(() => setCurrentLang("en"));

describe("who can be reached", () => {
  test("this computer's first, with the state its own rows have, then the busy ones of others; an offline device's last word is not told as now", () => {
    const o = overview([contact("Office", [mgr("Office", "lynx"), mgr("Office", "otter", "working")]), contact("Laptop", [mgr("Laptop", "panda", "working")], { online: false })], [mgr("me", "koala"), mgr("me", "rhino")]);
    expect(names(o, [row("Koala"), row("Rhino", { status: "needs_you", lastEventAt: "2027-01-01" })])).toEqual(["Koala: Idle", "Rhino: Waiting for you", "Otter: Working", "Lynx: Idle", "Panda: Offline"]);
  });
  test("what another device waits for is never said to wait for him", () => {
    expect(names(overview([contact("Budi", [mgr("Budi", "lynx", "needs_you")], { trust: "contact" })]))).toEqual(["Lynx: Waiting for an answer"]);
  });
  test("blocked people, requests and ended managers are not in it", () => {
    expect(names(overview([contact("X", [mgr("X", "a")], { blocked: true }), contact("Y", [mgr("Y", "b")], { state: "pending" }), contact("Z", [mgr("Z", "c", "exited")])]))).toEqual([]);
  });
});

describe("this computer's managers are those of the project list (T-1826)", () => {
  const roots = [project("/p/api"), project("/p/web")];
  const chats = [row("Koala"), row("Owl", { cwd: "/p/web" }), row("Lynx", { cwd: "/gone/app" }), row("plain", { callName: undefined, agent: undefined })];
  const over = { roots, doc: { ...emptySidebar(), alias: { "/p/web": "Shop" }, order: ["/p/web", "/p/api"] } };

  test("the same managers in the same order under the same project names; a chat without a listed project stays, under Temporary & removed", () => {
    const model = sidebar(chats, over);
    expect(model.temp.map((p) => p.root.id)).toEqual(["/gone/app"]);
    expect(own(chats, over).map((r) => [r.choice.project, r.choice.name])).toEqual(listedManagers(model).map((x) => [x.project, x.name]));
    expect(own(chats, over).map((r) => `${r.choice.project}/${r.choice.name}`).sort()).toEqual(["Shop/Owl", "api/Koala", "app/Lynx"]);
  });
  test("a folder taken off the list keeps its chat in sight; before the projects were read nothing is called removed", () => {
    expect(sidebar([row("Koala")], { roots, doc: { ...emptySidebar(), removed: ["/p/api"] } }).temp.map((p) => [p.root.id, p.chats.length])).toEqual([["/p/api", 1]]);
    expect(sidebar([row("Koala")], { roots: [] }).temp).toEqual([]);
  });
  test("Central is one row without a project title, in no project", () => {
    const all = [row("Koala"), row("Central", { central: true, agent: "central", cwd: "/data/central" })];
    expect(own(all).map((r) => [r.choice.name, r.choice.project, r.chat?.href.startsWith("#/central")])).toEqual([["Central", "", true], ["Koala", "api", false]]);
    expect(list(overview([]), all)).not.toMatch(/<span class="min-w-0 truncate">central</i);
  });
  test("one that sleeps says since when", () => {
    const sleeps = row("Owl", { status: "suspended", lastEventAt: new Date(NOW - 6 * 3_600_000).toISOString() });
    expect(names(overview([]), [sleeps])).toEqual(["Owl: Asleep · 6h ago"]);
    setCurrentLang("id");
    expect(names(overview([]), [sleeps])[0]).toStartWith("Owl: Tidur · 6 ");
  });
  test("an archived chat is marked to be left out, unless its manager works or waits for him; brought back it counts again", () => {
    const rows = [
      row("Owl", { status: "suspended", closing: true }), row("Koala", { closing: true }), row("Lynx", { status: "working", closing: true }),
      row("Otter", { status: "needs_you", closing: true }), row("Panda"),
    ];
    expect(Object.fromEntries(own(rows).map((r) => [r.choice.name, !!r.archived]))).toEqual({ Owl: true, Koala: true, Lynx: false, Otter: false, Panda: false });
    expect(own([row("Owl")])[0]!.archived).toBeUndefined();
  });
  test("a project whose only chat is archived leaves no heading behind", () => {
    const all = [row("Koala"), row("Owl", { cwd: "/p/web", closing: true })];
    const kept = own(all, { roots }).filter((r) => !r.archived);
    const html = renderToStaticMarkup(createElement(ReachList, { peers: overview([]), own: kept, now: NOW, canMention: true, conversations: [] }));
    expect(text(html)).toContain("Koala");
    expect(text(html)).not.toMatch(/Owl|web/);
  });
  test("the card's rows take the archive mark from the read the chat list makes, without a read of their own", async () => {
    let asked = 0;
    const socket = { on: () => () => {} } as never;
    const stop = subscribeManagerRows(socket, () => {}, { fetchRows: async () => { asked++; return [row("Owl")]; }, doc: { hidden: true, visibilityState: "hidden", addEventListener() {}, removeEventListener() {} } as never });
    await Bun.sleep(0);
    await readManagers(async () => ({ managers: [row("Owl", { closing: true })] }) as never);
    expect(getManagerRows()?.[0]?.closing).toBe(true);
    await readManagers(async () => ({ managers: [row("Owl")] }) as never);
    expect(getManagerRows()?.[0]?.closing).toBeUndefined();
    expect(asked).toBe(1);
    stop();
  });
  test("showing a chat opens what is folded over it, and only that; the filters go when they hide it", () => {
    const group = { id: "g", name: "G", color: "blue" as const };
    const doc = { ...emptySidebar(), groups: [group], member: { "/p/web": "g" } };
    const prefs = { ...DEFAULT_PREFS, folded: ["g", "", chatsKey("/p/web", false)] };
    const model = sidebar(chats, { roots, doc });
    expect(rowsOf(model, "id-Owl").slice(0, 2)).toEqual(["chat:id-Owl", "/p/web"]);
    expect(revealed(prefs, model, "id-Owl").folded).toEqual(["", chatsKey("/p/web", true)]);
    expect(revealed(prefs, model, "id-Lynx").folded).toContain(TEMP_OPEN);
    expect(revealed(prefs, model, "nobody")).toBe(prefs);
    const filters = { ...NO_FILTERS, status: ["working" as const] };
    expect(revealed({ ...prefs, filters }, sidebar(chats, { roots, doc, filters }), "id-Owl").filters).toEqual(NO_FILTERS);
  });
});

describe("the list", () => {
  const o = overview([contact("Office", [mgr("Office", "otter", "working")]), contact("Laptop", [mgr("Laptop", "panda")], { online: false })], [mgr("me", "koala")]);
  test("every state has one picture: moving work, else a still one", () => {
    const sleeps = row("Owl", { status: "suspended", lastEventAt: new Date(NOW - 6 * 3_600_000).toISOString() });
    const stopped = row("Lynx", { status: "suspended", exit: { reason: "owner", at: "" } });
    const local = [sleeps, stopped, row("Koala")];
    expect(own(local).map((r) => [r.choice.name, r.rest]).sort()).toEqual([["Koala", "idle"], ["Lynx", "paused"], ["Owl", "asleep"]]);
    const away = overview([contact("Budi", [mgr("Budi", "lynx", "needs_you"), mgr("Budi", "otter", "working")]), contact("Laptop", [mgr("Laptop", "panda")], { online: false })]);
    expect(reachRows(away, NOW).map((r) => r.mark ?? r.rest)).toEqual(["working", "helpers", "offline"]);
    const html = list(away, local);
    for (const act of ["asleep", "idle", "offline", "helpers", "paused"]) expect(html).toContain(`data-act="${act}" data-still="true"`);
    expect(html.match(/data-mark=|data-act=/g)).toHaveLength(6);
  });
  test("a computer's name wears the laptop, a server's the server; the name is text", () => {
    const mac = renderToStaticMarkup(createElement(DeviceName, { name: "<b>Mac</b>" }));
    expect(mac).toContain("lucide-laptop");
    expect(mac).toContain('<span class="min-w-0 truncate">&lt;b&gt;Mac');
    expect(renderToStaticMarkup(createElement(DeviceName, { name: "vps", server: true }))).toContain("lucide-server");
  });
  test("Central shows its own animal, else the letter", () => {
    const central = (animal: string | null) => list(overview([]), [row("Central", { central: true, agent: "central", animal })]);
    expect(central("owl")).toContain('data-animal="owl"');
    expect(central(null)).not.toContain("data-animal=");
  });
  test("a long project name is cut, its folder is not", () => {
    const o = overview([contact("Office", [mgr("Office", "otter")])]);
    o.contacts[0]!.projects[0]!.project = "p".repeat(40);
    expect(list(o)).toMatch(/<svg [^>]*lucide-folder-git-?2[^>]*size-3 shrink-0[^>]*>(?:(?!<\/svg>).)*<\/svg><span class="min-w-0 truncate">p{40}<\/span>/);
  });
  test("by device and project, with face, name and state; an offline device says so", () => {
    const html = list(o, [row("Koala")]);
    expect(text(html)).toMatch(/This computer.*api.*Koala.*Chat of Koala.*Idle/);
    expect(text(html)).toMatch(/Office.*shop.*Otter.*Working/);
    expect(text(html)).toMatch(/Laptop Offline · Seen 3h ago/);
    expect(html.match(/data-animal="koala"/g)).toHaveLength(3);
    setCurrentLang("id");
    expect(text(list(o, [row("Koala")]))).toMatch(/Komputer ini.*Koala.*Menganggur.*Laptop Offline/);
  });
  test("one click: this computer's manager opens its chat, another one goes into the message box; without a box a new message", () => {
    const html = list(o, [row("Koala")]);
    expect(html).toMatch(/<a href="#\/workspace\?root=%2Fp%2Fapi&amp;chat=id-Koala"[^>]*aria-label="Open the chat of Koala, api, Chat of Koala, Idle"/);
    expect(html).toMatch(/<button type="button"[^>]*aria-label="Message Otter, shop, Office, Working"/);
    expect(list(o, [row("Koala")], false)).toMatch(/<a href="#\/inbox\?new=Office%2Fotter"/);
  });
  test("eight a page with the pager, and a search only when there are more than eight", () => {
    const many = (n: number) => overview([contact("Office", Array.from({ length: n }, (_, i) => mgr("Office", `m${i}`)))]);
    expect(list(many(8))).not.toMatch(/type="search"| of 8/);
    const html = list(many(11));
    expect(html).toContain('type="search"');
    expect(html).toContain("1–8 of 11");
    expect(html.match(/data-animal=/g)).toHaveLength(8);
  });
  test("the managers have a heading, and no list reaches out of its group; none, no heading", () => {
    const html = list(o, [row("Koala")]);
    expect(html).toMatch(/<h3 class="[^"]*gap-1\.5[^"]*"><svg [^>]*lucide-bot [^>]*size-4[^>]*aria-hidden="true"[^>]*>(?:(?!<\/svg>).)*<\/svg><span class="min-w-0 truncate">Managers<\/span><\/h3>/);
    expect(html).not.toContain("-mx-");
    setCurrentLang("id");
    expect(list(o)).toContain(">Manager</span></h3>");
    expect(list(overview([]))).toBe("");
  });
  test("names of other devices are text", () => {
    expect(list(overview([contact("<b>x</b>", [{ ...mgr("x", "y"), call: "<i>y</i>" }])]))).not.toMatch(/<b>x|<i>y/);
  });
});

describe("where one computer ends and the next begins (T-1908)", () => {
  const groups = (html: string) => html.split('role="group"').slice(1);
  test("each computer stands in its own bordered box, its head with the laptop icon first, and only its own rows in it", () => {
    const html = list(overview([contact("Office", [mgr("Office", "otter")])], [mgr("me", "koala")]), [row("Koala")]);
    const [first, second, ...rest] = groups(html);
    expect(rest).toEqual([]);
    expect(html).toContain('<div class="flex min-w-0 flex-col gap-2"><div role="group"');
    for (const g of [first!, second!]) expect(g).toMatch(/^ aria-label="[^"]+" class="[^"]*overflow-hidden rounded-lg border"><p class="[^"]*min-h-7[^"]*border-b bg-muted [^"]*"><span [^>]*><svg [^>]*lucide-laptop[^>]*aria-hidden="true"/);
    expect(text(first!)).toMatch(/This computer.*Koala/);
    expect(first).not.toContain("Otter");
    expect(text(second!)).toMatch(/Office.*Otter/);
    expect(second).not.toContain("Koala");
  });
  test("a second project in a box stands a little apart; no project name, no empty line", () => {
    const o = overview([contact("Office", [mgr("Office", "otter")])]);
    o.contacts[0]!.projects.push({ project: "web", managers: [mgr("Office", "lynx")] });
    const html = list(o);
    expect(html).toMatch(/<p class="(?:(?!mt-1)[^"])*"><span title="shop"/);
    expect(html).toMatch(/<p class="[^"]* mt-1"><span title="web"/);
    o.contacts[0]!.projects = [{ project: "", managers: [mgr("Office", "otter")] }];
    expect(list(o)).not.toMatch(/lucide-folder-git|<p[^>]*><\/p>/);
  });
  test("the head of an offline computer says so at its right end", () => {
    const html = list(overview([contact("Laptop", [mgr("Laptop", "panda")], { online: false })]));
    expect(html).toMatch(/>Laptop<\/span><\/span><span class="inline-flex flex-none [^"]*"><svg [^>]*lucide-wifi-off[^>]*>(?:(?!<\/svg>).)*<\/svg>Offline · Seen 3h ago<\/span><\/p>/);
  });
  test("the head wraps: icon and name are one piece, a note that doesn't fit goes under the name", () => {
    const html = list(overview([contact("Laptop", [mgr("Laptop", "panda")], { online: false })]));
    expect(html).toMatch(/<p class="[^"]*min-h-7 [^"]*flex-wrap [^"]*justify-between [^"]*py-1 pr-2 pl-7 [^"]*"><span class="-ml-5 inline-flex max-w-\[calc\(100%\+1\.25rem\)\] min-w-0 [^"]*"><svg /);
  });
  test("project name and rows start where the head's text does, on rows tall enough for a finger", () => {
    const html = list(overview([contact("Office", [mgr("Office", "otter")])]));
    expect(html).toMatch(/<p class="flex min-w-0 px-2 [^"]*"><span title="shop"/);
    expect(html).toMatch(/<ul aria-label="shop" class="flex min-w-0 flex-col">/);
    expect(html).toMatch(/<button type="button"[^>]*class="[^"]* px-2 [^"]*max-sm:min-h-11/);
  });
  test("a long or hostile computer name is cut off, not wider than the card, and stays text", () => {
    const long = `<b>x</b>${"a".repeat(60)}`;
    const html = list(overview([contact(long, [mgr("x", "y")])]));
    expect(html).not.toContain("<b>");
    expect(html).toMatch(/<span title="&lt;b&gt;x&lt;\/b&gt;a{60}" class="min-w-0 truncate">&lt;b&gt;x/);
  });
  test("a computer that goes on on page 2 has its head there again", async () => {
    const restore = installTinyDom();
    try {
      const box = tinyBox();
      const root = createRoot(box);
      const peers = overview([contact("Office", Array.from({ length: 11 }, (_, i) => mgr("Office", `m${i}`)))]);
      flushSync(() => root.render(createElement(ReachList, { peers, own: [], now: NOW, canMention: true, conversations: [] })));
      flushSync(() => press(box, "Page 2"));
      const html = markupOf(box);
      expect(html).toContain("9–11 of 11");
      expect(html).toMatch(/<P class="[^"]*border-b bg-muted [^"]*">.*?<SPAN class="min-w-0 truncate" title="Office">Office</);
      flushSync(() => root.unmount());
      await Bun.sleep(40); // React's scheduled work still reads `window`
    } finally {
      restore();
    }
  });
});

test("the whole card is on screen once it was read, also with nothing new; before that, and where contacts may not be read, one line", () => {
  const place = (f: Parameters<typeof peopleFacts>[0]) => placeOf(peopleFacts(f), true);
  const none = { talks: [], contacts: [], loading: false, fail: null, okAt: NOW };
  expect(place({ ...none, peers: overview([]) })).toBe("card");
  expect(place({ ...none, peers: null })).toBe("line");
});
