import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DEFAULT_SETTINGS } from "../src/peers/peers.review.ts";
import { DIRECT_OFF_LINE, personLine } from "../src/web/components/inbox.people.tsx";
import { MuteControl, muteLine } from "../src/web/components/messages.mute.tsx";
import { ContactOff } from "../src/web/components/messages.off.tsx";
import { ContactDetail } from "../src/web/components/peers.contact.detail.tsx";
import { MessagesSettingsView } from "../src/web/components/settings.messages.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { settingsOff, turnOn, type TurnOn } from "../src/web/lib/inbox.thread.view.ts";
import { EXPIRY_DAYS_DEFAULT, type MessageSettings } from "../src/web/lib/messages.client.ts";
import { muteTarget, type PeerContact, type PeersOverview } from "../src/web/lib/peers.client.ts";
import { ENTRIES, focusSection, searchSettings, sectionOf } from "../src/web/lib/settings.registry.ts";

// test-only fixtures: invented people and devices
const NOW = Date.UTC(2026, 11, 19, 12, 0);
const HOUR = 3_600_000;
const noop = () => {};
const SETTINGS: MessageSettings = { talk: true, stopAll: false, expiryDays: 7, managersOff: [], devicesOff: [], direct: true };
const PHONE = "Changing this works on your computer.";
const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; resetSession(); });

const manager = (handle: string, call: string) => ({ handle, address: handle, label: call, name: null, call, status: "waiting", task: null });
const friend = (over: Partial<PeerContact> = {}): PeerContact => ({
  deviceId: "AAAA", tag: "AAAA", name: "Ana", trust: "contact", blocked: false, lastSeen: null, online: false, projects: [], state: "active",
  perms: { directory: true, call: true, projects: null }, via: null, direct: true, ...over,
});
const own = friend({ deviceId: "BBBB", name: "office", trust: "mine", projects: [{ project: "shop", managers: [manager("BBBB/rusa", "rusa")] }] });
const noCall = { directory: true, call: false, projects: null };
const overview = (...contacts: PeerContact[]): PeersOverview => ({
  me: { deviceId: "ME", tag: "ME", name: "air", hidden: [], projects: [{ project: "web", managers: [manager("ME/web", "kambing")] }] }, contacts, invites: [], linking: [],
});
const page = (settings: Partial<MessageSettings> = {}, contacts: PeerContact[] = [friend(), own], hint?: string) => renderToStaticMarkup(
  <MessagesSettingsView data={{ settings: { ...SETTINGS, ...settings }, overview: overview(...contacts) }} manageHint={hint} busy={false} dataVersion={0} onSave={noop} onTurnOn={noop} />);
const lines = (settings: Partial<MessageSettings>, ...contacts: PeerContact[]) => settingsOff({ ...SETTINGS, ...settings }, overview(...contacts));
/** Turn on, off with the reason as the tooltip of its wrapper. */
const lockedTurnOn = new RegExp(`title="${PHONE}"[^>]*><button[^>]*disabled=""[^>]*>Turn on`);

describe("Settings, Messages", () => {
  test("with the defaults it is Stop all and the audit log, and no switch", () => {
    const html = page();
    for (const s of ["Stop all", "Show the audit log"]) expect(html).toContain(s);
    for (const s of ["<input", 'role="switch"', "Turn on", "utomatic", "straight", "days"]) expect(html).not.toContain(s);
    expect(page({ stopAll: true })).toContain(">Resume</button>");
  });

  test("its description says how messages work in one sentence", () => {
    expect(sectionOf("messages").description).toBe("Your managers may talk with people you connected about projects you share; work, files, commands, secrets and money always need your Do it.");
  });

  test("the defaults have no line; each stored value that differs has one, with what puts it back", () => {
    expect(lines({}, friend(), own)).toEqual([]);
    const cases: [ReturnType<typeof lines>, string, TurnOn][] = [
      [lines({ talk: false }, friend()), "Messages between your managers and friends are off.", { perms: {}, settings: [{ talk: true }] }],
      [lines({ direct: false }, friend({ direct: false }), { ...own, direct: false }), "Messages from other devices don't go straight to your managers.", { perms: {}, settings: [{ direct: true }] }],
      [lines({ expiryDays: 1 }), "A request waits 1 day for you, then it expires.", { perms: {}, settings: [{ expiryDays: 7 }] }],
      [lines({}, friend({ direct: false })), "Messages from Ana are off.", { perms: { direct: true }, settings: [] }],
      [lines({}, friend({ perms: noCall })), "Messages from Ana are off.", { perms: { call: true }, settings: [] }],
      [lines({ devicesOff: ["AAAA"] }, friend()), "Messages from Ana are off.", { perms: {}, settings: [{ device: "AAAA", talk: true }] }],
      [lines({}, { ...own, direct: false }), "Messages from office don't go straight to your managers.", { perms: { direct: true }, settings: [] }],
      [lines({ managersOff: ["BBBB/rusa"] }, own), "Messages for rusa@shop (office) are off.", { perms: {}, settings: [{ manager: "BBBB/rusa", talk: true }] }],
      [lines({ managersOff: ["ME/gone"] }), "Messages for gone are off.", { perms: {}, settings: [{ manager: "ME/gone", talk: true }] }],
    ];
    for (const [got, text, on] of cases) expect(got.map((l) => [l.text, l.on])).toEqual([[text, on]]);
    expect(lines({}, friend({ direct: false, blocked: true }))).toEqual([]); // Block is the owner's own word, not a hidden switch
    expect(EXPIRY_DAYS_DEFAULT).toBe(DEFAULT_SETTINGS.expiryDays);
  });

  test("a line is on the page with its button, for the one person it is about", () => {
    const html = page({}, [friend({ direct: false }), friend({ deviceId: "CCCC", name: "Sari" })]);
    expect(html).toContain("Messages from Ana are off.");
    expect(html.match(/>Turn on<\/button>/g)).toHaveLength(1);
    expect(html).not.toContain("Sari");
    expect(page({ expiryDays: 30 })).toContain(">Use 7 days</button>");
  });

  test("on a phone the button is off with the reason; names are plain text", () => {
    const html = page({}, [friend({ name: "<img src=x>", direct: false })], PHONE);
    expect(html).toMatch(lockedTurnOn);
    expect(html).not.toContain("<img");
  });

  test("Turn on writes only what is off", async () => {
    const calls: [string, string, unknown][] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method === "POST" || init?.method === "PATCH") calls.push([init.method, String(url), JSON.parse(String(init.body))]);
      return Response.json(String(url) === "/api/session" ? { write: true, token: "t" } : {}); // test-only token
    }) as unknown as typeof fetch;
    await turnOn("AAAA", { perms: { call: true, direct: true }, settings: [{ talk: true }, { device: "AAAA", talk: true }] });
    await turnOn(null, { perms: {}, settings: [{ direct: true }] });
    expect(calls).toEqual([
      ["POST", "/api/peers/perms", { device: "AAAA", call: true, direct: true }],
      ["PATCH", "/api/peers/message-settings", { talk: true }],
      ["PATCH", "/api/peers/message-settings", { device: "AAAA", talk: true }],
      ["PATCH", "/api/peers/message-settings", { direct: true }],
    ]);
  });

  test("search finds only what is on the page, and an old link lands on the section", () => {
    const html = page();
    const found = ENTRIES.filter((e) => e.section === "messages").map((e) => e.id);
    expect(found).toEqual(["messages-stop", "messages-audit"]);
    for (const id of found) expect(html).toContain(`id="setting-${id}"`);
    for (const q of ["straight manager", "automatic replies", "days request", "message each other", "per device"]) expect(searchSettings(q).filter((e) => e.section === "messages")).toEqual([]);
    for (const id of ["messages-direct", "messages-wait", "messages-replies", "messages-talk", "messages-switches"]) expect(focusSection(id)).toBe("messages");
  });
});

describe("mute control", () => {
  test("muteLine words the time left and is null when not muted or ended", () => {
    expect(muteLine(null, NOW)).toBeNull();
    expect(muteLine(NOW - 1, NOW)).toBeNull();
    expect(muteLine(NOW + 30 * 60_000, NOW)).toBe("Muted for 30 min");
    expect(muteLine(NOW + 8 * HOUR, NOW)).toBe("Muted for 8 h");
    expect(muteLine(NOW + 2 * 24 * HOUR, NOW)).toBe("Muted for 2 d");
    expect(muteLine(Number.MAX_SAFE_INTEGER, NOW)).toBe("Muted forever");
  });

  test("offers the five choices, is off with the reason on a phone, and is on a contact's panel", () => {
    const mute = renderToStaticMarkup(<MuteControl name="budi" mutedUntil={null} now={NOW} onMute={noop} />);
    for (const s of ["Not muted", "Mute 1 hour", "Mute 8 hours", "Mute 1 day", "Mute Forever", 'aria-label="Mute budi"']) expect(mute).toContain(s);
    expect(mute).not.toContain(`disabled=""`);
    const phone = renderToStaticMarkup(<MuteControl name="budi" mutedUntil={null} now={NOW} hint={PHONE} onMute={noop} />);
    expect(phone).toContain(`disabled=""`);
    expect(phone).toContain(`title="${PHONE}"`);
    const panel = renderToStaticMarkup(<ContactDetail contact={friend({ mutedUntil: NOW + 8 * HOUR })} myProjects={[]} hidden={[]} now={NOW} run={async () => true} onCall={noop} onClose={noop} />);
    expect(panel).toContain("Muted for 8 h");
    expect(panel).toContain("still wait for you in the Inbox");
  });

  test("muteTarget posts the device or thread and the span to /api/peers/mute", async () => {
    const calls: [string, unknown][] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") calls.push([String(url), JSON.parse(String(init.body))]);
      return Response.json({ mutedUntil: null });
    }) as unknown as typeof fetch;
    await muteTarget({ thread: "T1" }, "off").catch(() => {});
    await muteTarget({ device: "AAAA" }, "8h").catch(() => {});
    expect(calls).toEqual([["/api/peers/mute", { thread: "T1", for: "off" }], ["/api/peers/mute", { device: "AAAA", for: "8h" }]]);
  });
});

describe("a person's details", () => {
  const panel = (c: PeerContact, hint?: string) => renderToStaticMarkup(<ContactDetail contact={c} myProjects={["web"]} hidden={[]} now={NOW} manageHint={hint} run={async () => true} onCall={noop} onClose={noop} />);
  const off = (c: PeerContact, settings: Partial<MessageSettings>) => renderToStaticMarkup(<ContactOff contact={c} settings={{ ...SETTINGS, ...settings }} onTurnOn={noop} />);

  test("with the defaults there is no switch and no line", () => {
    for (const c of [friend(), own, friend({ direct: undefined })]) {
      const html = panel(c);
      for (const s of ['role="switch"', "Turn on", "Permissions", "utomatic", "oes straight", "uses your tokens", "Chat with me"]) expect(html).not.toContain(s);
      expect(off(c, {})).toBe("");
    }
  });

  test("what is off for them has one line with Turn on, also what is off for everyone", () => {
    expect(panel(friend({ direct: false }))).toContain("Messages from Ana are off.");
    expect(panel(friend({ direct: false }), PHONE)).toMatch(lockedTurnOn);
    for (const s of [{ talk: false }, { devicesOff: ["AAAA"] }]) expect(off(friend(), s)).toContain("Messages from Ana are off.");
    expect(off({ ...own, direct: false }, {})).toContain("Messages from office don&#x27;t go straight to your managers.");
    for (const c of [friend({ blocked: true, direct: false }), friend({ state: "pending", direct: false })]) expect(off(c, {})).toBe("");
  });

  test("People says it only when it is off", () => {
    expect(personLine(friend({ direct: false }), NOW)).toContain(DIRECT_OFF_LINE);
    for (const c of [friend(), friend({ direct: undefined })]) expect(personLine(c, NOW)).not.toContain(DIRECT_OFF_LINE);
  });
});
