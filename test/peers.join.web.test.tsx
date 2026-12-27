import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { InvitePanel, joinedWith, JoinPanel, tellSentence, type MadeInvite } from "../src/web/components/peers.invite.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { clock, findCode, joinBody, joinWithLink, type PeerContact } from "../src/web/lib/peers.client.ts";

// Invented codes only.
const CODE = "cm-link:7K3Q000000000000-ABCDEFGHJKMNPQRS";
const NOW = new Date(2026, 11, 22, 14, 5).getTime();
const noop = () => {};
const ana: PeerContact = {
  deviceId: "A".repeat(16), tag: "AAAA", name: "Ana", trust: "contact", blocked: false, lastSeen: null, online: false, projects: [],
  state: "active", perms: { directory: true, call: true, projects: null }, via: null,
};
const made: MadeInvite = { link: CODE, expiresAt: NOW + 24 * 3_600_000, mine: false, known: [] };
const panel = (contacts: PeerContact[] = [], now = NOW) => renderToStaticMarkup(<InvitePanel made={made} contacts={contacts} now={now} onRenew={noop} onAccept={noop} />);

const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; resetSession(); });

describe("the code in whatever was pasted", () => {
  test("the bare code, the whole message, a chat line around it, small letters, an old join link", () => {
    for (const text of [CODE, `  ${CODE}\n`, tellSentence({ link: CODE, mine: false }),`Ana: "${CODE}". See you!`, CODE.toLowerCase(), `http://localhost:1/#/contacts?join=${encodeURIComponent(CODE)}`]) {
      expect([text, findCode(text)?.toUpperCase()]).toEqual([text, CODE.toUpperCase()]);
    }
    const bare = CODE.slice("cm-link:".length); // the server takes it without its prefix too
    expect(findCode(bare)).toBe(bare);
  });
  test("text without a whole code has none", () => {
    for (const text of ["", "hello", "cm-link:", CODE.slice(0, -1), `${CODE}X`, `X${CODE.slice("cm-link:".length)}`]) expect([text, findCode(text)]).toEqual([text, null]);
  });
});

describe("invite", () => {
  test("one button, the QR code beside it, what we wait for and how long it works", () => {
    const html = panel();
    expect(html.match(/<button/g)).toHaveLength(1);
    expect(html).toContain(">Copy invite<");
    expect(html).toContain('aria-label="Invite code as a QR code"');
    expect(html).toContain("Waiting for them to join");
    expect(html).toContain("lucide-clock");
    expect(html).toContain(`Works once, until ${clock(made.expiresAt)} tomorrow`);
    expect(panel([], made.expiresAt - 60_000)).toMatch(/Works once, until \d\d:\d\d\. /);
    for (const gone of ["Copy code", "Copy this sentence", "You accept", "<ol", "update to"]) expect(html).not.toContain(gone);
  });
  test("the message has the code on its own line, for a version that takes the bare code only", () => {
    const friend = tellSentence({ link: CODE, mine: false });
    expect(friend.split("\n")).toContain(CODE);
    expect(tellSentence({ link: CODE, mine: true })).toContain("This is one of my devices");
    expect(friend).not.toContain("This is one of my devices");
  });
  test("who joined is the new device, by its id; one that was linked before or of the other kind is not", () => {
    expect(joinedWith(made, [ana])).toBe(ana);
    expect(joinedWith({ ...made, known: [ana.deviceId] }, [ana])).toBeNull();
    expect(joinedWith(made, [{ ...ana, trust: "mine" }])).toBeNull();
  });
  test("a friend who still needs an Accept: one friendly line with the button; an unused code that ended offers a new one", () => {
    const html = panel([{ ...ana, state: "pending" }]);
    expect(html).toContain("Ana joined with your code.");
    expect(html).toContain(">Accept<");
    expect(html).not.toContain("cm-link");
    expect(html).not.toContain('role="alert"');
    const over = panel([], made.expiresAt);
    expect(over).toContain("This code expired before anyone used it.");
    expect(over).toContain(">Make a new code<");
    expect(over).not.toContain("cm-link");
  });
});

describe("join with a code", () => {
  const join = (initial?: string) => renderToStaticMarkup(<JoinPanel initial={initial} onJoined={noop} />);

  test("one box and one line that says what happens; no Join button to look for", () => {
    const html = join();
    expect(html).toContain("<textarea");
    expect(html).toContain("You are connected as soon as you paste it.");
    expect(html).not.toContain("<button");
  });

  test("'This is one of my devices' comes before the box, unchecked", () => {
    const html = join();
    expect(html).toMatch(/<input type="checkbox"(?![^>]*checked)/);
    expect(html.indexOf("This is one of my devices")).toBeLessThan(html.indexOf("<textarea"));
  });

  test("a link that brings a code never joins by itself: it waits for Join", () => {
    const html = join(CODE);
    expect(html).toContain(CODE);
    expect(html).toMatch(/<button[^>]*>Join</);
    expect(html).toMatch(/<input type="checkbox"(?![^>]*checked)/);
  });

  test("text without a code says so in plain words", () => expect(join("hello there")).toContain("There is no code in this text."));

  test("mine is sent only when ticked", () => {
    expect(joinBody("cm-link:x", false)).toEqual({ link: "cm-link:x" });
    expect(joinBody("cm-link:x", true)).toEqual({ link: "cm-link:x", mine: true });
  });

  test("the join answers with the device, so its chat can open; an expired code is told plainly", async () => {
    let answer = Response.json({ contact: { deviceId: ana.deviceId, name: "Ana" } });
    globalThis.fetch = (async (url: string) => (url === "/api/session" ? Response.json({ write: true, token: "t" }) : answer)) as unknown as typeof fetch; // test-only token
    expect((await joinWithLink(CODE)).contact.deviceId).toBe(ana.deviceId);
    answer = Response.json({ error: "no such invite", code: "not_found" }, { status: 404 });
    expect(await joinWithLink(CODE).catch((e: unknown) => e)).toMatchObject({ message: "This code was already used or has expired. Ask for a new one.", final: true });
    answer = Response.json({ error: "the relay did not answer", code: "failed" }, { status: 502 });
    expect(await joinWithLink(CODE).catch((e: unknown) => e)).toMatchObject({ final: false }); // worth another try
  });
});
