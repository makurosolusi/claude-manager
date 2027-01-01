import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { DESKTOP_ID } from "../src/desktop/desktop.types.ts";
import { allowlists, checkAccess, markActor } from "../src/server/access.guard.ts";
import { ownerElsewhere } from "../src/server/desktop.remote.ts";
import type { DesktopSource } from "../src/server/desktop.stream.ts";
import { cleanups, client, phone, start, until } from "./managers.term.fixture.ts";
import { makeRig, type Rig } from "./browser/session.deps";
import { useTempHome } from "./test.home.ts";
import { DESKTOP_NAME } from "../src/desktop/desktop.name.ts";

// Who may see the live picture of the Mac, and the picture on the real hub socket with a fake source.

useTempHome();
let rig: Rig;
beforeEach(() => void (rig = makeRig()));
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
  rig.stop();
});

const PHONE_IP = "192.168.1.30";
const MAC_IP = "192.168.1.20";
const PORT = 4000; // test-only: nothing listens, requests are built by hand
const own = () => new Set([MAC_IP, "fd7a:115c:a1e0::8", "fe80::1"]);

describe("ownerElsewhere", () => {
  const access = allowlists({ allowedHosts: [], allowedOrigins: [] }, "0.0.0.0", PORT);
  /** A request as the gate hands it on: the peer is noted by checkAccess. */
  const from = (ip: string, headers: Record<string, string> = {}) => {
    const req = new Request(`http://127.0.0.1:${PORT}/api/x`, { headers: { host: `127.0.0.1:${PORT}`, ...headers } });
    checkAccess(req, ip, access, () => true);
    return req;
  };

  test("a paired device on the network", async () => {
    const { cookie } = await phone(0);
    for (const ip of [PHONE_IP, `::ffff:${PHONE_IP}`, "100.101.1.2", "fd7a:115c:a1e0::9"]) expect([ip, ownerElsewhere(from(ip, { cookie }), own)]).toEqual([ip, true]);
  });

  test("the same cookie from this Mac, through a proxy, or from inside the process is not", async () => {
    const { cookie } = await phone(0);
    const here = ["127.0.0.1", "127.8.0.1", "::1", "::ffff:127.0.0.1", MAC_IP, `::ffff:${MAC_IP}`, "FD7A:115C:A1E0::8", "fe80::1%en0", "", "unknown", "local"];
    for (const ip of here) expect([ip, ownerElsewhere(from(ip, { cookie }), own)]).toEqual([ip, false]);
    for (const h of ["x-forwarded-for", "forwarded", "x-real-ip", "x-forwarded-host", "via"]) expect([h, ownerElsewhere(from(PHONE_IP, { cookie, [h]: PHONE_IP }), own)]).toEqual([h, false]);
    const inside = from(PHONE_IP, { cookie });
    markActor(inside, "manager:m1");
    expect(ownerElsewhere(inside, own)).toBe(false);
    expect(ownerElsewhere(new Request("http://x/", { headers: { cookie } }), own)).toBe(false); // no peer known
  });

  test("no cookie, an unknown one, or addresses that cannot be read", async () => {
    const { cookie } = await phone(0);
    expect(ownerElsewhere(from(PHONE_IP), own)).toBe(false);
    expect(ownerElsewhere(from(PHONE_IP, { cookie: "cm_device=nope" }), own)).toBe(false);
    expect(ownerElsewhere(from(PHONE_IP, { cookie }), () => new Set())).toBe(false);
    expect(
      ownerElsewhere(from(PHONE_IP, { cookie }), () => {
        throw new Error("no interfaces");
      }),
    ).toBe(false);
  });
});

/** A fake picture source and a hub with it; `off` turns the feature off. */
function hub(lan = true) {
  const s = { on: true, calls: 0, released: 0, watched: 0 };
  const source: DesktopSource = {
    enabled: () => s.on,
    watching: () => (s.watched++, () => void s.released++),
    frame: async () => {
      if (!s.on) throw Object.assign(new Error("off"), { code: "off" });
      s.calls++;
      return { data: "aGk=", w: 1440, h: 900, app: s.calls === 1 ? null : "Safari" };
    },
  };
  const port = start({ lan, hub: { terminalInput: () => "paired", browser: { deps: () => rig.deps, scanMs: 20, reapMs: 20, seen: false, chime: false, desktop: source } } });
  return { port, s };
}
type Client = Awaited<ReturnType<typeof client>>;
const frames = (c: Client, type: string) => c.frames.filter((f) => f.type === type);
const watch = (c: Client, mode = "stage") => c.send({ type: "bsub", id: DESKTOP_ID, mode });
function autoAck(c: Client): Client {
  const prev = c.ws.onmessage!;
  c.ws.onmessage = (e) => {
    prev.call(c.ws, e);
    const f = JSON.parse(String(e.data)) as Record<string, unknown>;
    if (f.type === "bframe") c.send({ type: "back", id: f.id, seq: f.seq });
  };
  return c;
}

describe("the live picture on the hub socket", () => {
  test("a paired phone watches; the scan neither ends the view nor lists it as a browser", async () => {
    const { port, s } = hub();
    const c = autoAck(await client(port, { cookie: (await phone(port)).cookie }));
    watch(c);
    const [first] = await c.wait("bframe");
    expect(first).toMatchObject({ id: DESKTOP_ID, data: "aGk=", w: 1440, h: 900 });
    await c.wait("bframe", 3); // over many scans and reap ticks
    expect(frames(c, "bframe").slice(0, 2).map((f) => f.app)).toEqual([null, "Safari"]); // whose window each one shows
    expect(frames(c, "berror")).toEqual([]);
    expect(frames(c, "bstate").at(-1)).toMatchObject({ stream: "live" });
    for (const e of frames(c, "bevent")) expect(JSON.stringify(e)).not.toContain(DESKTOP_ID);
    expect(frames(c, "bdownloads")).toEqual([]);
    expect(JSON.stringify(frames(c, "ready"))).not.toContain("elsewhere");
    expect(s.watched).toBe(1);
  });

  test("this computer, and a forwarded request, get no picture", async () => {
    const local = hub(false);
    const lan = hub();
    const { cookie } = await phone(lan.port);
    const cases = [await client(local.port, { cookie }), await client(local.port), await client(lan.port, { cookie, "x-forwarded-for": PHONE_IP })];
    for (const c of cases) {
      watch(c);
      expect((await c.wait("berror"))[0]).toMatchObject({ id: DESKTOP_ID, status: 403, error: "The live picture is only for a paired phone or computer elsewhere." });
    }
    await Bun.sleep(100);
    for (const c of cases) expect(frames(c, "bframe")).toEqual([]);
    expect([local.s.watched, lan.s.watched]).toEqual([0, 0]);
  });

  test("turned off: 404 before, and the view ends when it happens", async () => {
    const { port, s } = hub();
    const c = autoAck(await client(port, { cookie: (await phone(port)).cookie }));
    s.on = false;
    watch(c);
    expect((await c.wait("berror"))[0]).toMatchObject({ status: 404 });
    s.on = true;
    watch(c);
    await c.wait("bframe");
    s.on = false;
    expect((await c.wait("berror", 2))[1]).toMatchObject({ id: DESKTOP_ID, error: `live view ended: ${DESKTOP_NAME} is off` });
    expect([s.watched, s.released]).toEqual([1, 1]);
  });

  test("every input, navigation and page operation is refused, from the phone too", async () => {
    const { port } = hub();
    const c = autoAck(await client(port, { cookie: (await phone(port)).cookie }));
    watch(c);
    await c.wait("bframe");
    const sent = [
      { type: "binput", event: { type: "mouse", action: "move", x: 1, y: 1 } }, { type: "bnav", action: "goto", url: "https://example.com" }, { type: "bnav", action: "reload" },
      { type: "btab", action: "new" }, { type: "bcopy" }, { type: "bdialog", accept: true }, { type: "bresize", w: 800, h: 600 }, { type: "bchooser", cancel: true }, { type: "bcontrol", take: true },
    ];
    const answers = () => c.frames.filter((f) => f.type === "berror" || f.type === "bopres" || f.type === "bnavres");
    for (const [i, f] of sent.entries()) {
      c.send({ ...f, id: DESKTOP_ID });
      await until(() => answers().length > i);
      const a = answers()[i]!;
      expect([f.type, a.ok === true, String(a.error)]).toEqual([f.type, false, expect.stringMatching(/takes no input|no browser session/)]);
    }
    expect(rig.fake.calls()).toEqual([]);
  });

  test("a phone that does not ack gets no pile of frames; the last viewer to leave releases the source", async () => {
    const { port, s } = hub();
    const { cookie } = await phone(port);
    const [slow, fast] = [await client(port, { cookie }), autoAck(await client(port, { cookie }))];
    watch(slow);
    watch(fast);
    await fast.wait("bframe", 4);
    expect(frames(slow, "bframe").length).toBeLessThanOrEqual(2);
    fast.send({ type: "bunsub", id: DESKTOP_ID });
    await Bun.sleep(100);
    expect(s.released).toBe(0);
    slow.ws.close();
    await until(() => s.released === 1);
    const calls = s.calls;
    await Bun.sleep(500);
    expect([s.calls, s.watched, s.released]).toEqual([calls, 1, 1]);
  });
});
