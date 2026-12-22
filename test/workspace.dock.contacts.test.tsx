import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ContactRow, ContactRows, ContactsBody, countsText } from "../src/web/components/workspace.dock.contacts.tsx";
import type { PeerContact } from "../src/web/lib/peers.client.ts";
import { DOCK_CARD_TITLES } from "../src/web/lib/workspace.layout.ts";

// test-only fixtures
const mgr = (handle: string) => ({ handle, address: handle, label: handle, name: null, status: "idle", task: null });
const contact = (over: Partial<PeerContact> = {}): PeerContact => ({
  deviceId: "d1", tag: "A1B2", name: "budi-mbp", trust: "contact", blocked: false, lastSeen: 1, online: true, state: "active", via: null,
  perms: { directory: true, call: false, projects: null },
  projects: [{ project: "site", managers: [mgr("d1/a"), mgr("d1/b")] }, { project: "api", managers: [mgr("d1/c")] }], ...over,
});
const rows = (contacts: PeerContact[], openId: string | null = null) =>
  renderToStaticMarkup(createElement(ContactRows, { contacts, busy: false, openId, onOpen: () => {}, onAct: () => {} }));

const realFetch = globalThis.fetch;
// The fetch stub below must not outlive its test: left in place, a later file in the same process gets a token for the
// managers socket, the socket goes on to connect, and `location` (no DOM here) throws inside that test.
afterEach(() => { globalThis.fetch = realFetch; });

describe("Contacts widget", () => {
  test("has its title in the registry", () => {
    expect(DOCK_CARD_TITLES.contacts).toBe("Contacts");
  });
  test("a row shows name, Friend, counts and Allow messages; a granted one shows Stop messages", () => {
    const out = rows([contact()]);
    expect(out).toContain("budi-mbp");
    expect(out).toContain("Friend");
    expect(out).toContain(">Allow messages<");
    expect(out).not.toContain("Mine");
    expect(out).toContain("2 projects · 3 managers");
    expect(out).toContain('aria-label="Allow budi-mbp to message my managers"');
    expect(rows([contact({ trust: "mine", perms: { directory: true, call: true, projects: null } })])).toMatch(/Your device.*Stop messages/s);
    expect(countsText({ projects: [] })).toBe("No projects shared yet");
  });
  test("a request shows Accept and Decline first, and never the project ticks", () => {
    const out = rows([contact(), contact({ deviceId: "d2", name: "ani", state: "pending" })], "d2");
    expect(out.indexOf("ani")).toBeLessThan(out.indexOf("budi-mbp"));
    expect(out).toContain(">Accept<");
    expect(out).toContain(">Decline<");
    expect(out).not.toContain('type="checkbox"');
  });
  test("expanding shows one tick per project, ticked unless the grant leaves it out", () => {
    const out = rows([contact({ perms: { directory: true, call: true, projects: ["site"] } })], "d1");
    expect(out).toContain("Projects budi-mbp may see");
    expect(out).toMatch(/checked=""[^>]*\/><span[^>]*>site</);
    expect(out).toMatch(/<input type="checkbox"\/><span[^>]*>api</);
  });
  test("buttons are 44 px targets under sm", () => {
    expect(rows([contact()])).toContain("max-sm:h-11");
  });
  test("unticking a project writes deny, not a shorter allow-list; a denied project shows unticked", async () => {
    const sent: unknown[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url === "/api/session") return Response.json({ write: true, token: "t" }); // test-only token
      sent.push(JSON.parse(String(init?.body)));
      return Response.json({ contact: { perms: {} } });
    }) as unknown as typeof fetch;
    const acts: (() => Promise<unknown>)[] = [];
    const tree = ContactRow({ contact: contact(), busy: false, open: true, onToggleOpen: () => {}, onAct: (_w, fn) => acts.push(fn) });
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
    const denied = renderToStaticMarkup(createElement(ContactRows, { contacts: [contact({ perms: { directory: true, call: false, projects: null, deny: ["site"] } })], busy: false, openId: "d1", onOpen: () => {}, onAct: () => {} }));
    expect(denied.match(/checked=""/g)?.length).toBe(1);
  });
  test("the widget lists 5 contacts, then Show more (N left) and See all; the panel lists 20 with no See all", () => {
    const many = Array.from({ length: 8 }, (_, i) => contact({ deviceId: `d${i}`, name: `peer-${i}` }));
    const out = rows(many);
    expect(out.match(/<li /g)?.length).toBe(5);
    expect(out).toContain("Show more (3 left)");
    expect(out).toContain('href="#/inbox?people=1"');
    const panel = renderToStaticMarkup(createElement(ContactRows, { contacts: many, panel: true, busy: false, openId: null, onOpen: () => {}, onAct: () => {} }));
    expect(panel.match(/<li /g)?.length).toBe(8);
    expect(panel).not.toContain("See all");
  });
  test("an online contact has a live dot with its spoken state", () => {
    expect(rows([contact()])).toContain("Online");
  });
  test("before the first answer it says it is loading", () => {
    expect(renderToStaticMarkup(createElement(ContactsBody))).toContain("Loading…");
  });
});
