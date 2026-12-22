import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { MuteControl, muteLine } from "../src/web/components/messages.mute.tsx";
import { PeerSwitches, SWITCHES_EXPLAIN, TalkSwitch } from "../src/web/components/messages.switches.tsx";
import { ContactDetail } from "../src/web/components/peers.contact.detail.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { DirectSettings } from "../src/web/components/settings.messages.tsx";
import { DIRECT_ON_LINE, DIRECT_OFF_LINE, mayText } from "../src/web/components/inbox.people.tsx";
import { searchSettings } from "../src/web/lib/settings.registry.ts";
import { saveSettings } from "../src/web/lib/messages.client.ts";
import { muteTarget, setPerms, type PeerContact } from "../src/web/lib/peers.client.ts";

const NOW = Date.UTC(2026, 11, 19, 12, 0);
const HOUR = 3_600_000;
const noop = () => {};
const SETTINGS = { talk: true, stopAll: false, expiryDays: 7, managersOff: ["DEV2/rusa"], devicesOff: ["AAAA"] };
const devices = [{ deviceId: "AAAA", name: "budi-mbp" }, { deviceId: "BBBB", name: "siti" }];
const managers = [{ handle: "DEV1/kambing", label: "kambing@proj" }, { handle: "DEV2/rusa", label: "rusa@proj (siti)" }];
const PHONE = "Reviewing messages works on your computer. This phone can only look.";
const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; resetSession(); });
/** The switches as Settings › Messages shows them. */
const MessageSwitches = (p: Parameters<typeof PeerSwitches>[0]) => <><TalkSwitch {...p} /><PeerSwitches {...p} /></>;

/** The `checked` attribute of the checkbox whose label contains `text`. */
const checked = (html: string, text: string): boolean => {
  const m = new RegExp(`<input[^>]*type="checkbox"([^>]*)/?><span[^>]*>${text}`).exec(html);
  if (!m) throw new Error(`no switch "${text}"`);
  return /checked/.test(m[1]!);
};

describe("settings switches", () => {
  test("shows the global switch, one per device and manager with the server's state, and the explanation", () => {
    const html = renderToStaticMarkup(<MessageSwitches settings={SETTINGS} devices={devices} managers={managers} busy={false} onSave={noop} />);
    expect(html).toContain("Managers may message other managers");
    expect(html).toContain(SWITCHES_EXPLAIN);
    expect(checked(html, "Managers may message other managers")).toBe(true);
    expect(checked(html, "Managers may talk with budi-mbp")).toBe(false); // in devicesOff
    expect(checked(html, "Managers may talk with siti")).toBe(true);
    expect(checked(html, "kambing@proj may message managers")).toBe(true);
    expect(checked(html, "rusa@proj \\(siti\\) may message managers")).toBe(false); // in managersOff
    expect(html).not.toContain(`disabled=""`);
  });

  test("on a phone every switch is disabled and the reason is the tooltip", () => {
    const html = renderToStaticMarkup(<MessageSwitches settings={SETTINGS} devices={devices} managers={managers} manageHint={PHONE} busy={false} onSave={noop} />);
    expect((html.match(/type="checkbox"/g) ?? []).length).toBe(5);
    expect((html.match(/disabled=""/g) ?? []).length).toBe(5);
    expect(html).toContain(`title="${PHONE}"`);
  });

  test("names from other devices render as text, never as HTML", () => {
    const html = renderToStaticMarkup(<MessageSwitches settings={SETTINGS} devices={[{ deviceId: "X", name: "<img src=x onerror=1>" }]} managers={[]} busy={false} onSave={noop} />);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  test("a switch sends talk for the device or manager through PATCH message-settings", async () => {
    const calls: [string, string, unknown][] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push([init?.method ?? "GET", String(url), init?.body ? JSON.parse(String(init.body)) : undefined]);
      return Response.json({ ...SETTINGS });
    }) as unknown as typeof fetch;
    await saveSettings({ talk: false, device: "AAAA" }).catch(() => {});
    await saveSettings({ talk: true, manager: "DEV2/rusa" }).catch(() => {});
    const patches = calls.filter((c) => c[0] === "PATCH");
    expect(patches.map((c) => [c[1], c[2]])).toEqual([["/api/peers/message-settings", { talk: false, device: "AAAA" }], ["/api/peers/message-settings", { talk: true, manager: "DEV2/rusa" }]]);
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
    const own = renderToStaticMarkup(<MuteControl name="budi" mutedUntil={null} now={NOW} onMute={noop} />);
    for (const s of ["Not muted", "Mute 1 hour", "Mute 8 hours", "Mute 1 day", "Mute Forever", 'aria-label="Mute budi"']) expect(own).toContain(s);
    expect(own).not.toContain(`disabled=""`);
    const phone = renderToStaticMarkup(<MuteControl name="budi" mutedUntil={null} now={NOW} hint={PHONE} onMute={noop} />);
    expect(phone).toContain(`disabled=""`);
    expect(phone).toContain(`title="${PHONE}"`);
    const contact: PeerContact = { deviceId: "AAAA", tag: "AAAA", name: "budi", trust: "contact", blocked: false, lastSeen: null, online: false, projects: [], state: "active",
      perms: { directory: true, call: true, projects: null }, via: null, mutedUntil: NOW + 8 * HOUR };
    const panel = renderToStaticMarkup(<ContactDetail contact={contact} myProjects={[]} hidden={[]} now={NOW} run={async () => true} onCall={noop} onClose={noop} />);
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

describe("messages straight to the manager", () => {
  const person: PeerContact = { deviceId: "AAAA", tag: "AAAA", name: "budi", trust: "contact", blocked: false, lastSeen: null, online: false, projects: [], state: "active",
    perms: { directory: true, call: true, projects: null }, via: null };
  const view = (direct: boolean | undefined, others: { deviceId: string; name: string; direct?: boolean }[] = []) =>
    renderToStaticMarkup(<DirectSettings settings={{ ...SETTINGS, direct }} devices={others} busy={false} onSave={noop} onDirect={noop} />);

  test("the global switch, then a row only for a device that differs", () => {
    const out = view(true, [{ deviceId: "A", name: "budi", direct: false }, { deviceId: "B", name: "sari-pc", direct: true }, { deviceId: "C", name: "old" }]);
    expect(out.match(/role="switch"/g)).toHaveLength(2);
    expect(out).toContain("budi: goes straight to the manager");
    expect(out).not.toContain("sari-pc");
  });
  test("no switch when the server does not say", () => expect(view(undefined)).not.toContain('role="switch"'));
  test("Cmd+K finds it", () => expect(searchSettings("straight manager").map((e) => e.id)).toContain("messages-direct"));
  test("People says it in plain words", () => {
    expect(mayText({ ...person, direct: true })).toBe(DIRECT_ON_LINE);
    expect(mayText({ ...person, direct: false })).toBe(DIRECT_OFF_LINE);
    expect(mayText(person)).toBe("They can only talk");
  });
  test("a person's details have the switch only when the server says", () => {
    const panel = (c: PeerContact) => renderToStaticMarkup(<ContactDetail contact={c} myProjects={[]} hidden={[]} now={NOW} run={async () => true} onCall={noop} onClose={noop} />);
    expect(panel({ ...person, direct: false })).toContain("Their messages wait for you");
    expect(panel({ ...person, direct: false })).toContain('aria-checked="false"');
    expect(panel(person)).not.toContain('role="switch"');
  });
  test("the switches send direct to the server", async () => {
    const calls: [string, unknown][] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method === "POST" || init?.method === "PATCH") calls.push([String(url), JSON.parse(String(init.body))]);
      return Response.json({});
    }) as unknown as typeof fetch;
    await saveSettings({ direct: false }).catch(() => {});
    await setPerms("AAAA", { direct: true }).catch(() => {});
    expect(calls).toEqual([["/api/peers/message-settings", { direct: false }], ["/api/peers/perms", { device: "AAAA", direct: true }]]);
  });
});
