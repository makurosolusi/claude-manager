import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ContactRows, ContactsBody, countsText } from "../src/web/components/workspace.dock.contacts.tsx";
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

describe("Contacts widget", () => {
  test("has its title in the registry", () => {
    expect(DOCK_CARD_TITLES.contacts).toBe("Contacts");
  });
  test("a row shows name, Friend, counts and Allow; a granted one shows Revoke", () => {
    const out = rows([contact()]);
    expect(out).toContain("budi-mbp");
    expect(out).toContain("Friend");
    expect(out).toContain("2 projects · 3 managers");
    expect(out).toContain('aria-label="Allow budi-mbp to message my managers"');
    expect(rows([contact({ trust: "mine", perms: { directory: true, call: true, projects: null } })])).toMatch(/Mine.*Revoke/s);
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
  test("before the first answer it says it is loading", () => {
    expect(renderToStaticMarkup(createElement(ContactsBody))).toContain("Loading…");
  });
});
