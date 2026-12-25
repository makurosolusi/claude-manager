import { afterEach, describe, expect, test } from "bun:test";
import { addressBook, INTERFACES_TTL_MS, ownComputer } from "../src/server/own.computer.ts";
import { learnOwnComputer, resetSoundRing, sameComputer } from "../src/web/lib/sound.ring.ts";

const LAN = "192.168.1.20";
const TAILNET = "100.64.0.8";
const TAILNET6 = "fd7a:115c:a1e0::8";
const PHONE = "192.168.1.30";
const own = () => new Set([LAN, TAILNET, TAILNET6]);
const ask = (peer: string, headers: Record<string, string> = {}) => ownComputer(new Request("http://x/", { headers }), peer, own);
const forwarded = (chain: string) => ({ "x-forwarded-for": chain });

describe("the server says whether a page is on this computer", () => {
  test("a direct connection: one of its own addresses, or another device", () => {
    for (const peer of [LAN, `::ffff:${LAN}`, TAILNET, TAILNET6]) expect(ask(peer)).toBe(true);
    expect(ask(PHONE)).toBe(false);
    expect(ask("")).toBe(false);
  });

  test("loopback nothing forwarded is left to the page", () => {
    for (const peer of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) expect(ask(peer)).toBeUndefined();
  });

  test("through a proxy on this computer the forwarded client counts", () => {
    for (const client of [TAILNET, LAN, `::ffff:${LAN}`, "127.0.0.1"]) expect(ask("127.0.0.1", forwarded(client))).toBe(true);
    expect(ask("::1", forwarded("100.101.1.2"))).toBe(false);
    expect(ask(LAN, forwarded(PHONE))).toBe(false);
    expect(ask("127.0.0.1", forwarded(`${PHONE}, 127.0.0.1`))).toBe(false);
  });

  test("a proxy elsewhere, or one that names no client, is not this computer", () => {
    expect(ask(PHONE, forwarded(LAN))).toBe(false);
    expect(ask("127.0.0.1", { via: "1.1 proxy" })).toBe(false);
  });

  test("the interfaces are read again after a while", () => {
    let t = 0, address = LAN;
    const book = addressBook(() => ({ en0: [{ address }] }) as never, () => t);
    expect(book().has(LAN)).toBe(true);
    address = "10.0.0.5";
    t = INTERFACES_TTL_MS - 1;
    expect(book().has(LAN)).toBe(true);
    t = INTERFACES_TTL_MS;
    expect([...book()]).toEqual(["10.0.0.5"]);
  });
});

describe("the page follows the answer", () => {
  afterEach(resetSoundRing);
  const lan = { hostname: LAN, port: "5757" };
  const local = { hostname: "localhost", port: "5757" };
  const tunnel = { hostname: "localhost", port: "6001" };

  test("yes is silent at any address, no rings", () => {
    learnOwnComputer({ type: "ready", own: true });
    expect([sameComputer(lan, 5757), sameComputer({ hostname: "office.local", port: "5757" }, 5757)]).toEqual([true, true]);
    learnOwnComputer({ type: "ready", own: false });
    expect(sameComputer(local, 5757)).toBe(false);
  });

  test("no answer (an older server, or plain loopback): the name and port decide", () => {
    learnOwnComputer({ type: "ready", own: true });
    learnOwnComputer({ type: "ready" });
    expect([sameComputer(local, 5757), sameComputer(tunnel, 5757), sameComputer(lan, 5757)]).toEqual([true, false, false]);
  });
});
