import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { ReachList } from "../src/web/components/workspace.dock.reach.tsx";
import { peopleFacts } from "../src/web/components/workspace.dock.people.tsx";
import { placeOf } from "../src/web/lib/workspace.dock.rule.ts";
import type { PeerContact, PeerManager, PeersOverview } from "../src/web/lib/peers.client.ts";
import { reachRows } from "../src/web/lib/workspace.dock.reach.ts";

// T-1146: the People card is always there and names every manager that can be reached, on this computer and on the linked ones.

// test-only fixtures
const NOW = 1_800_000_000_000;
const mgr = (device: string, name: string, status = "idle"): PeerManager => ({ handle: `${device}/${name}`, address: name, label: name, name: null, call: name, animal: "koala", callAddress: `${name}@p.${device}`, status, task: null });
const contact = (name: string, managers: PeerManager[], over: Partial<PeerContact> = {}): PeerContact => ({
  deviceId: name, tag: "A1B2", name, trust: "mine", blocked: false, lastSeen: NOW - 3 * 3_600_000, online: true, state: "active", via: null, perms: { directory: true, call: true, projects: null },
  projects: managers.length ? [{ project: "shop", managers }] : [], ...over,
});
const overview = (contacts: PeerContact[], mine: PeerManager[] = []): PeersOverview => ({ me: { deviceId: "me", tag: "0", name: "Mac", hidden: [], projects: mine.length ? [{ project: "api", managers: mine }] : [] }, contacts, invites: [], linking: [] });
const row = (name: string, over: object = {}): ManagerRow => ({ id: `id-${name}`, label: `api · ${name}`, cwd: "/p/api", status: "waiting", exit: null, createdAt: "", lastEventAt: null, ...over }) as unknown as ManagerRow;
const names = (o: PeersOverview, local: ManagerRow[] = []) => reachRows(o, local, NOW).map((r) => `${r.choice.name}: ${r.words}`);
const list = (o: PeersOverview, local: ManagerRow[] = [], canMention = true) => renderToStaticMarkup(createElement(ReachList, { peers: o, local, now: NOW, canMention, conversations: [] }));
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
afterEach(() => setCurrentLang("en"));

describe("who can be reached", () => {
  test("the busy ones first, this computer's with the state its own rows have; an offline device's last word is not told as now", () => {
    const o = overview([contact("Office", [mgr("Office", "lynx"), mgr("Office", "otter", "working")]), contact("Laptop", [mgr("Laptop", "panda", "working")], { online: false })], [mgr("me", "koala"), mgr("me", "rhino")]);
    expect(names(o, [row("koala"), row("rhino", { status: "needs_you" })])).toEqual(["Rhino: Waiting on you", "Otter: Working", "Koala: Idle", "Lynx: Idle", "Panda: Offline"]);
  });
  test("what another device waits for is never said to wait for him", () => {
    expect(names(overview([contact("Budi", [mgr("Budi", "lynx", "needs_you")], { trust: "contact" })]))).toEqual(["Lynx: Waiting for an answer"]);
  });
  test("blocked people, requests and ended managers are not in it", () => {
    expect(names(overview([contact("X", [mgr("X", "a")], { blocked: true }), contact("Y", [mgr("Y", "b")], { state: "pending" }), contact("Z", [mgr("Z", "c", "exited")])]))).toEqual([]);
  });
});

describe("the list", () => {
  const o = overview([contact("Office", [mgr("Office", "otter", "working")]), contact("Laptop", [mgr("Laptop", "panda")], { online: false })], [mgr("me", "koala")]);
  test("by device and project, with face, name and state; an offline device says so", () => {
    const html = list(o, [row("koala")]);
    expect(text(html)).toMatch(/This computer.*api.*Koala.*Idle/);
    expect(text(html)).toMatch(/Office.*shop.*Otter.*Working/);
    expect(text(html)).toMatch(/Laptop Offline · Seen 3h ago/);
    expect(html.match(/data-animal="koala"/g)).toHaveLength(3);
    setCurrentLang("id");
    expect(text(list(o, [row("koala")]))).toMatch(/Komputer ini.*Koala.*Menganggur.*Laptop Offline/);
  });
  test("one click: this computer's manager opens its chat, another one goes into the message box; without a box a new message", () => {
    const html = list(o, [row("koala")]);
    expect(html).toMatch(/<a href="#\/workspace\?chat=id-koala"[^>]*aria-label="Open the chat of Koala, api, Idle"/);
    expect(html).toMatch(/<button type="button"[^>]*aria-label="Message Otter, shop, Office, Working"/);
    expect(list(o, [row("koala")], false)).toMatch(/<a href="#\/inbox\?new=Office%2Fotter"/);
  });
  test("eight a page with the pager, and a search only when there are more than eight", () => {
    const many = (n: number) => overview([contact("Office", Array.from({ length: n }, (_, i) => mgr("Office", `m${i}`)))]);
    expect(list(many(8))).not.toMatch(/type="search"| of 8/);
    const html = list(many(11));
    expect(html).toContain('type="search"');
    expect(html).toContain("1–8 of 11");
    expect(html.match(/data-animal=/g)).toHaveLength(8);
  });
  test("names of other devices are text", () => {
    expect(list(overview([contact("<b>x</b>", [{ ...mgr("x", "y"), call: "<i>y</i>" }])]))).not.toMatch(/<b>x|<i>y/);
  });
});

test("the whole card is on screen once it was read, also with nothing new; before that, and where contacts may not be read, one line", () => {
  const place = (f: Parameters<typeof peopleFacts>[0]) => placeOf(peopleFacts(f), true);
  const none = { talks: [], contacts: [], loading: false, fail: null, okAt: NOW };
  expect(place({ ...none, peers: overview([]) })).toBe("card");
  expect(place({ ...none, peers: null })).toBe("line");
});
