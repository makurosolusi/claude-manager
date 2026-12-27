import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ContactRow, ContactRows } from "../src/web/components/workspace.dock.contacts.tsx";
import { composeHref } from "../src/web/pages/inbox.page.tsx";
import type { PeerContact, PeerManager } from "../src/web/lib/peers.client.ts";

// test-only fixtures
const mgr = (handle: string, over: Partial<PeerManager> = {}): PeerManager => ({ handle, address: handle, label: handle, name: null, status: "idle", task: null, ...over });
const contact = (over: Partial<PeerContact> = {}): PeerContact => ({
  deviceId: "d1", tag: "A1B2", name: "budi-mbp", trust: "contact", blocked: false, lastSeen: 1, online: true, state: "active", via: null,
  perms: { directory: true, call: false, projects: null },
  projects: [{ project: "site", managers: [mgr("d1/a"), mgr("d1/b")] }, { project: "api", managers: [mgr("d1/c")] }], ...over,
});
const rows = (contacts: PeerContact[], mine: { myProjects?: string[]; hidden?: string[] } = {}, panel = true) =>
  renderToStaticMarkup(createElement(ContactRows, { contacts, panel, now: 60_001, busy: false, onAct: () => {}, ...mine }));
const one = (managers: PeerManager[], project = "tracea", over: Partial<PeerContact> = {}) => contact({ projects: [{ project, managers }], ...over });

const realFetch = globalThis.fetch;
// The fetch stub below must not outlive its test: left in place, a later file in the same process gets a token for the
// managers socket, the socket goes on to connect, and `location` (no DOM here) throws inside that test.
afterEach(() => { globalThis.fetch = realFetch; });

describe("the contacts of the People card", () => {
  test("a click on the name writes to that person; its managers and the project ticks sit in the row's menu", () => {
    const out = rows([contact({ perms: { directory: true, call: true, projects: null } })], { myProjects: ["mine-a"] });
    expect(out).toMatch(/<button type="button" aria-label="Write to budi-mbp"[^>]*>budi-mbp<\/button>/);
    expect(out).toMatch(/aria-label="Managers and projects of budi-mbp"/);
    const menu = out.slice(out.indexOf('popover="auto"'));
    expect(menu).toContain('aria-label="More about budi-mbp"');
    expect(menu).toContain("Message d1/a, site");
    expect(menu).toContain("Projects budi-mbp may see");
  });
  test("a row says who it is and when it was last seen", () => {
    expect(rows([contact()])).toContain(">Friend · Online<");
    expect(rows([contact({ online: false })])).toContain(">Friend · Seen 1m ago<");
  });
  test("a row carries each manager with its project", () => {
    const out = rows([one([mgr("d1/a", { call: "peacock", animal: "peacock" })])]);
    expect(out).toContain("budi-mbp");
    expect(out).toContain("Friend");
    expect(out).toMatch(/data-animal="peacock".*>Peacock<.*>tracea</s);
    expect(out).not.toContain("1 project");
  });
  test("Write is on every row of a person, with managers or without; a row says what keeps an answer", () => {
    const none = (over: Partial<PeerContact>) => rows([contact({ projects: [], ...over })]);
    for (const [over, words] of [
      [{}, "You can write to budi-mbp. They share no managers yet."],
      [{ listed: false }, "Getting its managers…"],
      [{ listed: false, online: false }, "Offline: its managers show when it is back"],
      [{ heard: false }, "budi-mbp has not answered yet. You can write: your messages are kept."],
    ] as const) {
      expect(none(over)).toContain(words);
      expect(none(over)).toMatch(/<button(?![^>]*disabled="")[^>]*aria-label="Write to budi-mbp"/);
    }
    expect(rows([contact()])).toContain('aria-label="Write to budi-mbp"');
  });
  test("a blocked person has Unblock and the reason, not Write", () => {
    const out = rows([contact({ blocked: true })]);
    expect(out).toContain("Blocked. Nothing they write reaches you.");
    expect(out).toContain('aria-label="Unblock budi-mbp"');
    expect(out).not.toContain('aria-label="Write to budi-mbp"');
  });
  test("every manager's line names its project, and one without an animal shows its initial", () => {
    const out = rows([one([mgr("d1/a"), mgr("d1/b")])]);
    expect(out.split(">tracea<").length - 1).toBe(2);
    expect(out).toContain(">D<");
  });
  test("ended managers are left out beside live ones, and shown as ended when all have ended", () => {
    const mixed = rows([one([mgr("old", { status: "exited" }), mgr("live")])]);
    expect(mixed).toContain(">live<");
    expect(mixed).not.toContain(">old<");
    const ended = rows([one([mgr("old", { status: "exited" })])]);
    expect(ended).toContain(">old<");
    expect(ended).toContain(">ended<");
  });
  test("more than 3 managers: the first 3, then a button for the rest", () => {
    const out = rows([one(["m1", "m2", "m3", "m4", "m5"].map((h) => mgr(h)))]);
    expect(out).toContain(">m3<");
    expect(out).not.toContain(">m4<");
    expect(out).toMatch(/<button[^>]*aria-expanded="false"[^>]*>2 more</);
  });
  test("a manager with no conversation yet links to a new message; a blocked or pending contact's does not", () => {
    const m = [mgr("d1/a b", { call: "peacock" })];
    const out = rows([one(m)]);
    expect(out).toContain(`href="${composeHref("all", "d1/a b").replace(/&/g, "&amp;")}"`);
    expect(out).toContain('aria-label="Message Peacock, tracea"');
    expect(rows([one(m, "tracea", { blocked: true })])).toContain(">Peacock<");
    for (const over of [{ blocked: true }, { state: "pending" as const }]) expect(rows([one(m, "tracea", over)])).not.toContain("new=");
  });
  test("names from another device are text, cut with a tooltip", () => {
    const out = rows([one([mgr("h", { name: "<b>x</b>" })], "<i>p</i>")]);
    expect(out).not.toContain("<b>x</b>");
    expect(out).not.toContain("<i>p</i>");
    expect(out).toMatch(/title="Message &lt;b&gt;x&lt;\/b&gt;" class="[^"]*truncate/);
    expect(out).toMatch(/title="&lt;i&gt;p&lt;\/i&gt;".*<\/svg><span class="min-w-0 truncate">&lt;i&gt;p/);
  });
  test("no switch for messages; when they are off the row says so with Turn on", () => {
    const on = rows([contact({ perms: { directory: true, call: true, projects: null } })]);
    for (const s of ["Stop messages", "Allow messages", "Turn on"]) expect(on).not.toContain(s);
    const off = rows([contact()]);
    expect(off).toContain("Messages from budi-mbp are off.");
    expect(off).toMatch(/>Turn on<\/button>/);
    expect(rows([contact({ blocked: true })])).not.toContain("Turn on");
  });
  test("a request shows Accept and Decline first, and never the project ticks", () => {
    const out = rows([contact(), contact({ deviceId: "d2", name: "ani", state: "pending" })]);
    expect(out.indexOf("ani")).toBeLessThan(out.indexOf("budi-mbp"));
    expect(out).toContain("ani joined with your code. Accept, then you can write to each other.");
    expect(out).toContain(">Accept<");
    expect(out).toContain(">Decline<");
    expect(out).not.toContain('aria-label="Write to ani"');
    expect(out).not.toContain('type="checkbox"');
  });
  test("the ticks are this device's projects, not the contact's; a hidden one cannot be ticked", () => {
    const out = rows([contact({ perms: { directory: true, call: true, projects: ["mine-a"] } })], { myProjects: ["mine-a", "mine-b", "secret"], hidden: ["secret"] });
    expect(out).toContain("Projects budi-mbp may see");
    expect(out).toMatch(/checked=""[^>]*\/><span[^>]*>mine-a</);
    expect(out).toMatch(/<input type="checkbox"\/><span[^>]*>mine-b</);
    expect(out).toMatch(/<input type="checkbox" disabled=""\/><span[^>]*>secret \(hidden from everyone\)</);
    expect(out).not.toMatch(/>site<\/span><\/label>/);
    expect(rows([contact()])).toContain("This device has no projects with managers yet.");
  });
  test("a project tick's name wraps instead of being cut, so \"(hidden from everyone)\" stays readable", () => {
    const out = rows([contact()], { myProjects: ["secret"], hidden: ["secret"] });
    expect(out).toContain('<span class="min-w-0 break-words">secret (hidden from everyone)</span>');
  });
  test("\"ended\" sits outside the box that shares the line between name and project", () => {
    const out = rows([one([mgr("old", { status: "exited" })])]);
    expect(out).toMatch(/<span class="flex min-w-0 flex-1[^"]*"><span title="Message old"[^>]*>old<\/span><span title="tracea"[^>]*><svg [^>]*lucide-folder-git[^>]*>(?:(?!<\/svg>).)*<\/svg><span[^>]*>tracea<\/span><\/span><\/span><span[^>]*><svg [^>]*lucide-circle-check[^>]*>(?:(?!<\/svg>).)*<\/svg>ended</);
  });
  test("Accept and Decline wrap together", () => {
    expect(rows([contact({ state: "pending" })])).toMatch(/<span class="flex gap-2 [^"]*"><button[^>]*>Accept<\/button><button[^>]*>Decline<\/button><\/span>/);
  });
  test("buttons are 44 px targets under sm", () => {
    const out = rows([contact(), contact({ deviceId: "d2", name: "ani", state: "pending" })]);
    for (const b of out.match(/<button [^>]*>(Accept|Decline)</g)!) expect(b).toContain("max-sm:after:absolute");
  });
  test("unticking a project writes deny, not a shorter allow-list; a denied project shows unticked", async () => {
    const sent: unknown[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url === "/api/session") return Response.json({ write: true, token: "t" }); // test-only token
      sent.push(JSON.parse(String(init?.body)));
      return Response.json({ contact: { perms: {} } });
    }) as unknown as typeof fetch;
    const acts: (() => Promise<unknown>)[] = [];
    const tree = ContactRow({ contact: contact(), now: 2, myProjects: ["site", "api"], busy: false, onAct: (_w, fn) => acts.push(fn) });
    const inputs: { props: { checked: boolean; onChange: () => void } }[] = [];
    const walk = (n: unknown): void => {
      if (Array.isArray(n)) return n.forEach(walk);
      if (!n || typeof n !== "object" || !("props" in n)) return;
      const el = n as { type: unknown; props: { children?: unknown; checked: boolean; onChange: () => void } };
      if (el.type === "input") inputs.push(el as never);
      walk(el.props.children);
    };
    walk(tree);
    expect(inputs.map((i) => i.props.checked)).toEqual([true, true]);
    inputs[0]!.props.onChange();
    await acts[0]!();
    expect(sent).toEqual([{ device: "d1", deny: ["site"] }]);
    const denied = rows([contact({ perms: { directory: true, call: false, projects: null, deny: ["site"] } })], { myProjects: ["site", "api"] });
    expect(denied.match(/checked=""/g)?.length).toBe(1);
  });
  test("the card lists 5 who are around a page; who was not here lately waits behind \"others\"; the panel lists everybody", () => {
    const many = Array.from({ length: 8 }, (_, i) => contact({ deviceId: `d${i}`, name: `peer-${i}` }));
    const out = rows(many, {}, false);
    expect(out.match(/<li /g)?.length).toBe(5);
    expect(out).toContain("1–5 of 8");
    const away = rows([contact(), contact({ deviceId: "d2", name: "eko", online: false, lastSeen: null })], {}, false);
    expect(away).not.toContain("eko");
    expect(away).toMatch(/<button[^>]*aria-expanded="false"[^>]*>1 other</);
    const panel = rows(many);
    expect(panel.match(/<li /g)?.length).toBe(8);
    expect(panel).not.toContain("See all");
  });
  test("an online contact has a live dot with its spoken state", () => {
    expect(rows([contact()])).toContain('<span class="sr-only">Online</span>');
  });
});
