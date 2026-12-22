import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { AddDeviceMenu } from "../src/web/components/peers.add.menu.tsx";
import { ContactDetail } from "../src/web/components/peers.contact.detail.tsx";
import { unreadTotal } from "../src/web/components/peers.conversations.tsx";
import { PendingInvites, QR_GONE_HINT } from "../src/web/components/peers.invite.list.tsx";
import { DevicesView } from "../src/web/components/peers.sections.tsx";
import { ContactsPage } from "../src/web/pages/contacts.page.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { parseHash, withParams } from "../src/web/lib/hash.route.ts";
import {
  clock, groupContacts, joinFromHash, joinHref, linkingLabel, PHONE_MANAGE_HINT, projectPatch, setPerms, sharesProject, splitInvites, toggleProject,
  type PeerContact, type PeerInvite, type PeersOverview,
} from "../src/web/lib/peers.client.ts";

const NOW = Date.UTC(2026, 11, 18, 12, 0);
const noop = () => {};
const contact = (over: Partial<PeerContact>): PeerContact => ({
  deviceId: "D".repeat(16), tag: "DDDD", name: "dev", trust: "contact", blocked: false, lastSeen: null, online: false, projects: [],
  state: "active", perms: { directory: false, call: false, projects: [] }, via: null, ...over,
});
const office = contact({ deviceId: "M2PA".padEnd(16, "0"), tag: "M2PA", name: "office", trust: "mine", online: true, via: "air-malik", perms: { directory: true, call: true, projects: null } });
const budi = contact({ deviceId: "A1B2".padEnd(16, "0"), tag: "A1B2", name: "budi-mbp", lastSeen: NOW - 5 * 60_000, perms: { directory: true, call: false, projects: ["cm-feedback"] } });
const rina = contact({ deviceId: "C3D4".padEnd(16, "0"), tag: "C3D4", name: "rina-pc", state: "pending" });
const invite = (over: Partial<PeerInvite>): PeerInvite => ({ id: "I1", trust: "contact", expiresAt: NOW + 3_600_000, auto: false, ...over });
const overview = (over: Partial<PeersOverview> = {}): PeersOverview => ({
  me: { deviceId: "7K3Q".padEnd(16, "0"), tag: "7K3Q", name: "air-malik", hidden: [], projects: [{ project: "cm-feedback", managers: [] }, { project: "office-app", managers: [] }] },
  contacts: [], invites: [], linking: [], ...over,
});

const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; resetSession(); });

describe("contacts sections", () => {
  test("contacts group into my devices, friends and requests, each sorted by name", () => {
    const g = groupContacts([budi, rina, office, contact({ name: "aaa", trust: "mine" })]);
    expect(g.mine.map((c) => c.name)).toEqual(["aaa", "office"]);
    expect(g.friends.map((c) => c.name)).toEqual(["budi-mbp"]);
    expect(g.requests.map((c) => c.name)).toEqual(["rina-pc"]);
  });

  test("the page lists this device first, then own devices, friends, requests and friend invites", () => {
    const html = renderToStaticMarkup(<DevicesView data={overview({ contacts: [budi, rina, office], invites: [invite({})] })} now={NOW} links={new Map()}
      onOpen={noop} onAccept={noop} onDecline={noop} onCancelInvite={noop} onAddDevice={noop} />);
    const order = ["My devices (2)", "air-malik", "This device", "office", "Mine · Online · via air-malik", "Friends (1)", "budi-mbp", "Friend · Seen 5m ago · Chat · 1 shared project",
      "Requests (1)", "rina-pc", "wants to link", "Accept", "Decline", "Pending invites (1)", "Friend · ends"];
    const at = order.map((s) => html.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(html).not.toContain("No devices yet");
  });

  test("nothing linked: the empty state says what linking does and offers Add device", () => {
    const html = renderToStaticMarkup(<DevicesView data={overview()} now={NOW} links={new Map()} onOpen={noop} onAccept={noop} onDecline={noop} onCancelInvite={noop} onAddDevice={noop} />);
    expect(html).toContain("No devices yet");
    expect(html).toContain("Link another computer running claude-manager and your managers can message each other. No SSH needed.");
    expect(html).toMatch(/<button[^>]*>Add device</);
  });

  test("another device's text is escaped, never HTML", () => {
    const html = renderToStaticMarkup(<DevicesView data={overview({ contacts: [contact({ name: "<img src=x onerror=alert(1)>" })] })} now={NOW} links={new Map()}
      onOpen={noop} onAccept={noop} onDecline={noop} onCancelInvite={noop} onAddDevice={noop} />);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });
});

describe("?add=1", () => {
  test("opens the three choices without the header menu being clicked", () => {
    const before = Object.getOwnPropertyDescriptor(globalThis, "location");
    const page = (hash: string) => {
      Object.defineProperty(globalThis, "location", { configurable: true, value: { hash, hostname: "localhost" } });
      return renderToStaticMarkup(<ContactsPage dataVersion={0} />);
    };
    try {
      const open = page("#/contacts?add=1");
      const section = open.slice(open.indexOf('<section aria-label="Add device"'));
      for (const s of ["My device", "Friend", "Join", "Close"]) expect(section).toContain(s);
      expect(page("#/contacts")).not.toContain('<section aria-label="Add device"');
    } finally {
      if (before) Object.defineProperty(globalThis, "location", before);
      else Reflect.deleteProperty(globalThis, "location");
    }
  });

  test("the parameter is dropped from the address once used, keeping the others", () => {
    expect(withParams(parseHash("#/contacts?range=7d&add=1"), { add: undefined })).toBe("#/contacts?range=7d");
  });
});

describe("invites", () => {
  test("automatic mesh invites and own-device invites are not listed as friend invites", () => {
    const list = [invite({ id: "F" }), invite({ id: "M", trust: "mine", auto: true }), invite({ id: "O", trust: "mine" }), invite({ id: "X", auto: true })];
    const { friends, others } = splitInvites(list);
    expect(friends.map((i) => i.id)).toEqual(["F"]);
    expect(others).toBe(3);
  });

  test("only automatic invites: a muted line, no friend row and no Cancel", () => {
    const html = renderToStaticMarkup(<PendingInvites invites={[invite({ trust: "mine", auto: true })]} links={new Map()} onCancel={noop} />);
    expect(html).toContain("Pending invites (0)");
    expect(html).toContain("Also open: 1 automatic invite that link");
    expect(html).not.toContain("Cancel");
  });

  test("Show QR works for a code made in this visit; an older one says why it is off", () => {
    const i = invite({});
    expect(renderToStaticMarkup(<PendingInvites invites={[i]} links={new Map([[i.expiresAt, "cm-link:x"]])} onCancel={noop} />)).not.toContain(QR_GONE_HINT);
    expect(renderToStaticMarkup(<PendingInvites invites={[i]} links={new Map()} onCancel={noop} />)).toContain(QR_GONE_HINT);
  });

  test("the join link round-trips the code", () => {
    const code = "cm-link:7K3Q000000000000-ABCDEFGHJKMNPQRS";
    expect(joinHref(code)).toStartWith("#/contacts?join=");
    expect(joinFromHash(joinHref(code))).toBe(code);
    expect(joinFromHash("#/contacts")).toBe("");
  });
});

describe("linking label", () => {
  test("an old node reads 'needs 3.26+' with its retry time", () => {
    const retryAt = NOW + 20 * 60_000;
    expect(linkingLabel({ node: "noc-1", at: NOW, reason: "answered something that is not JSON (an older claude-manager without `peers`?)", retryAt }))
      .toBe(`Linking… needs 3.26+ · retry ${clock(retryAt)}`);
  });

  test("other reasons show as given; no retry means not linked", () => {
    expect(linkingLabel({ node: "n", at: NOW, reason: "timed out", retryAt: NOW })).toBe(`Linking… timed out · retry ${clock(NOW)}`);
    expect(linkingLabel({ node: "n", at: NOW, reason: "you unlinked it", retryAt: null })).toBe("Not linked · you unlinked it");
  });

  test("the row sits under my devices", () => {
    const html = renderToStaticMarkup(<DevicesView data={overview({ linking: [{ node: "noc-1", at: NOW, reason: "timed out", retryAt: NOW }] })} now={NOW} links={new Map()}
      onOpen={noop} onAccept={noop} onDecline={noop} onCancelInvite={noop} onAddDevice={noop} />);
    expect(html).toContain("noc-1");
    expect(html).toContain("Linking… timed out");
    expect(html).toContain("My devices (2)"); // this device + the linking row: the count matches the rows shown
    expect(html).not.toContain("No devices yet");
  });
});

describe("permissions", () => {
  test("a toggle posts the device and only the changed field", async () => {
    const sent: { url: string; body: unknown }[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (url === "/api/session") return Response.json({ write: true, token: "t" }); // test-only token
      sent.push({ url, body: JSON.parse(String(init?.body)) });
      return Response.json({ contact: { perms: { directory: true, call: false, projects: [] } } });
    }) as unknown as typeof fetch;
    await setPerms(budi.deviceId, { call: true });
    await setPerms(budi.deviceId, { projects: toggleProject(budi.perms, ["cm-feedback", "office-app"], "office-app") });
    expect(sent).toEqual([
      { url: "/api/peers/perms", body: { device: budi.deviceId, call: true } },
      { url: "/api/peers/perms", body: { device: budi.deviceId, projects: ["cm-feedback", "office-app"] } },
    ]);
  });

  test("the detail panel's ticks write deny, so projects added later stay open", () => {
    const open = { directory: true, call: true, projects: null };
    expect(projectPatch(open, "b")).toEqual({ deny: ["b"] });
    const denied = { ...open, deny: ["b", "c"] };
    expect(sharesProject(denied, "b")).toBe(false);
    expect(sharesProject(denied, "new-project")).toBe(true);
    expect(projectPatch(denied, "b")).toEqual({ deny: ["c"] }); // ticking again opens it, no allow-list appears
    const allowList = { ...open, projects: ["a"] }; // a grant stored before 3.28
    expect(sharesProject(allowList, "b")).toBe(false);
    expect(projectPatch(allowList, "b")).toEqual({ deny: [], projects: ["a", "b"] });
    expect(projectPatch(allowList, "a")).toEqual({ deny: ["a"] });
  });

  test("unticking a project when all are shared keeps the others", () => {
    expect(toggleProject({ directory: true, call: true, projects: null }, ["a", "b", "c"], "b")).toEqual(["a", "c"]);
  });

  test("the panel shows the three permissions, shared projects and the danger zone", () => {
    const html = renderToStaticMarkup(<ContactDetail contact={budi} myProjects={["cm-feedback", "office-app"]} hidden={[]} now={NOW} run={async () => true} onCall={noop} onClose={noop} />);
    for (const s of ["Chat with me (always)", "See my projects", "Message my managers (each message waits for your review in Messages)", "Shared projects", "cm-feedback", "office-app", "Danger zone", "Block", "Unlink"]) expect(html).toContain(s);
    expect(html).toContain("#A1B2 · Friend · Seen 5m ago");
  });
});

describe("paired phone", () => {
  const disabledWithHint = (html: string, label: string) =>
    expect(html).toMatch(new RegExp(`title="${PHONE_MANAGE_HINT}"[^>]*><button[^>]*disabled=""[^>]*>${label}`));

  test("Add device, Accept, Decline and Cancel are off with the hint", () => {
    disabledWithHint(renderToStaticMarkup(<AddDeviceMenu onPick={noop} manageHint={PHONE_MANAGE_HINT} />), "Add device");
    const html = renderToStaticMarkup(<DevicesView data={overview({ contacts: [rina], invites: [invite({})] })} now={NOW} manageHint={PHONE_MANAGE_HINT} links={new Map()}
      onOpen={noop} onAccept={noop} onDecline={noop} onCancelInvite={noop} onAddDevice={noop} />);
    for (const l of ["Accept", "Decline", "Cancel"]) disabledWithHint(html, l);
    expect(html).not.toContain(">Add device<");
  });

  test("the detail panel's toggles, Block and Unlink are off; Chat stays on", () => {
    const html = renderToStaticMarkup(<ContactDetail contact={budi} myProjects={["cm-feedback"]} hidden={[]} now={NOW} manageHint={PHONE_MANAGE_HINT} run={async () => true} onCall={noop} onClose={noop} />);
    disabledWithHint(html, "Block");
    disabledWithHint(html, "Unlink");
    expect(html.match(/<input type="checkbox"[^>]*disabled=""/g)?.length).toBe(4);
  });

  test("on a computer the same buttons are on", () => {
    const html = renderToStaticMarkup(<DevicesView data={overview({ contacts: [rina] })} now={NOW} links={new Map()} onOpen={noop} onAccept={noop} onDecline={noop} onCancelInvite={noop} onAddDevice={noop} />);
    expect(html).not.toContain(PHONE_MANAGE_HINT);
    expect(html).not.toMatch(/disabled=""[^>]*>Accept/);
  });
});

describe("conversations tab", () => {
  test("the unread count adds every thread", () => {
    expect(unreadTotal([{ id: "a", title: "", members: 2, paused: false, unread: 2 }, { id: "b", title: "", members: 2, paused: false, unread: 1 }])).toBe(3);
  });
});
