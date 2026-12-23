import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PeopleList } from "../src/web/components/inbox.people.tsx";
import { ContactDetail } from "../src/web/components/peers.contact.detail.tsx";
import { InviteQr } from "../src/web/components/peers.invite.tsx";
import { PendingInvites, QR_GONE_HINT } from "../src/web/components/peers.invite.list.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { copyText } from "../src/web/lib/copy.text.ts";
import {
  clock, groupContacts, linkingLabel, mainManager, PHONE_MANAGE_HINT, projectPatch, setPerms, sharesProject, splitInvites, toggleProject,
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
const manager = (call: string, status = "waiting") => ({ handle: `D/${call}`, address: call, label: call, name: null, call, animal: call, status, task: null });
const people = (over: Partial<PeersOverview>, manageHint?: string) => renderToStaticMarkup(
  <PeopleList data={overview(over)} threads={[]} now={NOW} manageHint={manageHint} links={new Map()} onWrite={noop} onDetails={noop} onAccept={noop} onDecline={noop} onUnblock={noop} onCancelInvite={noop} onConnect={noop} />);

const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; resetSession(); });

describe("contacts sections", () => {
  test("contacts group into my devices, friends and requests, each sorted by name", () => {
    const g = groupContacts([budi, rina, office, contact({ name: "aaa", trust: "mine" })]);
    expect(g.mine.map((c) => c.name)).toEqual(["aaa", "office"]);
    expect(g.friends.map((c) => c.name)).toEqual(["budi-mbp"]);
    expect(g.requests.map((c) => c.name)).toEqual(["rina-pc"]);
  });

  test("the panel lists requests first, then friends, own devices, friend invites and this computer", () => {
    const html = people({ contacts: [budi, rina, office], invites: [invite({})] });
    const order = ["Just joined", "rina-pc", "joined with your code.", "Accept", "Decline", "Friends", "budi-mbp", "Seen 5m ago", "My devices", "office", "Online",
      "Pending invites (1)", "Friend · ends", "This computer", "air-malik"];
    const at = order.map((s) => html.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  test("nothing linked: it says what linking does and offers the three ways", () => {
    const html = people({});
    expect(html).toContain("Send someone a code. Once they join, you can write to each other.");
    for (const s of ["Connect someone", "I have a code", "Another computer of mine"]) expect(html).toContain(s);
  });

  test("another device's text is escaped, never HTML", () => {
    const html = people({ contacts: [contact({ name: "<img src=x onerror=alert(1)>", projects: [{ project: "<b>p</b>", managers: [manager("<script>")] }] })] });
    for (const raw of ["<img", "<b>p", "<script>"]) expect(html).not.toContain(raw);
    expect(html).toContain("&lt;img");
  });

  test("a person has one row with the face their chat has, and their managers under the name, each with its own", () => {
    const html = people({ contacts: [contact({ name: "nabila", projects: [{ project: "shop", managers: [manager("rusa"), manager("gajah")] }] })] });
    expect(html).toMatch(/data-people-face=""[^>]*>N</);
    for (const animal of ["rusa", "gajah"]) expect(html).toContain(`data-animal="${animal}"`);
    expect(html.match(/<li /g)).toHaveLength(2); // nabila and this computer
    expect(html).toContain('aria-label="Managers of nabila"');
    expect(html).toContain('aria-label="Write to Rusa, manager in shop"');
  });

  test("the main manager is Central, else one that has not ended, else the first", () => {
    const of = (...m: ReturnType<typeof manager>[]) => mainManager([{ project: "p", managers: m }])?.label ?? null;
    expect(of(manager("a", "working"), manager("central", "exited"))).toBe("central");
    expect(of(manager("a", "exited"), manager("b"))).toBe("b");
    expect(of(manager("a", "exited"))).toBe("a");
    expect(of()).toBeNull();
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

  test("the code is given alone: a link to this dashboard would open nothing on another computer", () => {
    const html = renderToStaticMarkup(<InviteQr link="cm-link:7K3Q000000000000-ABCDEFGHJKMNPQRS" />);
    expect(html).toContain(">cm-link:7K3Q000000000000-ABCDEFGHJKMNPQRS<");
    expect(html).toContain("Copy invite");
    expect(html).not.toContain("#/");
    expect(html).not.toContain("join link");
  });

  /** Replaces globals for one check and puts them back, removing the ones that were not there. */
  const withGlobals = async (fake: Record<string, unknown>, check: () => unknown) => {
    const was = Object.keys(fake).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
    for (const [k, value] of Object.entries(fake)) Object.defineProperty(globalThis, k, { configurable: true, value });
    try { await check(); } finally {
      for (const [k, d] of was) if (d) Object.defineProperty(globalThis, k, d); else Reflect.deleteProperty(globalThis, k);
    }
  };

  test("Share invite is there where the browser can share, and only there", async () => {
    const html = () => renderToStaticMarkup(<InviteQr link="cm-link:x" />);
    await withGlobals({ navigator: { share: async () => {} } }, () => expect(html()).toContain("Share invite"));
    await withGlobals({ navigator: {} }, () => expect(html()).not.toContain("Share invite"));
  });

  test("copying works on a phone over plain http too, from inside the open panel", async () => {
    const log: string[] = [];
    const area = { style: { cssText: "" }, value: "", select: () => log.push(`select ${area.value}`), remove: () => log.push("remove") };
    const at = (name: string) => ({ append: () => log.push(`in ${name}`) });
    const page = (open: unknown[], ok: boolean) => ({ createElement: () => area, querySelectorAll: () => open, body: at("page"), execCommand: (c: string) => { log.push(c); return ok; } });
    await withGlobals({ navigator: {}, document: page([at("panel")], true) }, () => copyText("code"));
    expect(log.splice(0)).toEqual(["in panel", "select code", "copy", "remove"]);
    await withGlobals({ navigator: {}, document: page([], false) }, () => expect(copyText("code")).rejects.toThrow("does not allow it"));
    expect(log).toEqual(["in page", "select code", "copy", "remove"]);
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
    const html = people({ linking: [{ node: "noc-1", at: NOW, reason: "timed out", retryAt: NOW }] });
    expect(html.indexOf("My devices")).toBeLessThan(html.indexOf("noc-1"));
    expect(html).toContain("Linking… timed out");
    expect(html).not.toContain("Send someone a code");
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

  test("the panel shows what they can see, folded, and the danger zone", () => {
    const html = renderToStaticMarkup(<ContactDetail contact={budi} myProjects={["cm-feedback", "office-app"]} hidden={[]} now={NOW} run={async () => true} onCall={noop} onClose={noop} />);
    for (const s of ["See my projects", "cm-feedback", "office-app", "Danger zone", "Block", "Unlink"]) expect(html).toContain(s);
    expect(html).toMatch(/<details(?![^>]* open)[^>]*><summary[^>]*>.*?What budi-mbp can see<\/summary>/);
    expect(html).toContain("#A1B2 · Friend · Seen 5m ago");
  });
});

describe("paired phone", () => {
  const disabledWithHint = (html: string, label: string) =>
    expect(html).toMatch(new RegExp(`title="${PHONE_MANAGE_HINT}"[^>]*><button[^>]*disabled=""[^>]*>${label}`));

  const on = (html: string, label: string) => expect(html).toMatch(new RegExp(`<button(?![^>]*disabled="")[^>]*>${label}</button>`));

  test("inviting a friend, Cancel and Unblock work; the other ways to connect are not offered; Accept and Decline are off with the hint", () => {
    const html = people({ contacts: [rina, contact({ blocked: true })], invites: [invite({})] }, PHONE_MANAGE_HINT);
    for (const l of ["Connect someone", "Cancel", "Unblock"]) on(html, l);
    for (const l of ["I have a code", "Another computer of mine"]) expect(html).not.toContain(l);
    for (const l of ["Accept", "Decline"]) disabledWithHint(html, l);
  });

  test("in the detail panel Block works and says what it does; the ticks and Unlink are off, and it says why", () => {
    const html = renderToStaticMarkup(<ContactDetail contact={budi} myProjects={["cm-feedback"]} hidden={[]} now={NOW} manageHint={PHONE_MANAGE_HINT} run={async () => true} onCall={noop} onClose={noop} />);
    on(html, "Block");
    expect(html).toContain("You can unblock them later.");
    expect(html).toContain(`>${PHONE_MANAGE_HINT}<`);
    disabledWithHint(html, "Unlink");
    expect(html.match(/<input type="checkbox"[^>]*disabled=""/g)?.length).toBe(2);
  });

  test("on a computer the same buttons are on", () => {
    const html = people({ contacts: [rina] });
    expect(html).not.toContain(PHONE_MANAGE_HINT);
    expect(html).not.toMatch(/disabled=""[^>]*>Accept/);
  });
});
