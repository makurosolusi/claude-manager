import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { serveHost, type HandlerContext } from "../src/host/host.socket.ts";
import { lineReader } from "../src/host/host.socket.io.ts";
import type { HostEvent } from "../src/host/host.types.ts";
import type { LinkFrame, OpenLink, SharedApp } from "../src/messages/messages.apps.ts";
import { createLinkHub, linkVerbs, parseShared, type LinkHub } from "../src/messages/messages.link.ts";
import type { RoleRecord } from "../src/nodes/nodes.types.ts";
import { posixOnly, sockIn } from "./test.platform.ts";

const SEC = 1000;
const MIN = 60 * SEC;

/** A fake clock whose timers fire in order while time is moved. */
function fakeClock() {
  let at = 1_000_000;
  const timers = new Set<{ due: number; fn: () => void }>();
  return {
    now: () => at,
    setTimer(fn: () => void, ms: number) {
      const t = { due: at + ms, fn };
      timers.add(t);
      return () => void timers.delete(t);
    },
    pass(ms: number) {
      const end = at + ms;
      for (;;) {
        const next = [...timers].filter((t) => t.due <= end).sort((a, b) => a.due - b.due)[0];
        if (!next) break;
        timers.delete(next);
        at = next.due;
        next.fn();
      }
      at = end;
    },
    pending: () => timers.size,
  };
}

const app = (badge: string | null = "3", id = "a.b"): SharedApp => ({ id, name: "Chat", badge });
const box = () => {
  const got: LinkFrame[] = [];
  return { got, tell: (f: LinkFrame) => void got.push(f) };
};

let clock: ReturnType<typeof fakeClock>;
let hub: LinkHub;
beforeEach(() => {
  clock = fakeClock();
  hub = createLinkHub(clock);
});

describe("parseShared", () => {
  test("keeps good apps, no badge apart from an unreadable one, and takes the first of an id", () => {
    expect(parseShared([{ ...app(""), extra: 1 }, app("9"), app("2", "c"), app(null, "d")])).toEqual([app(""), app("2", "c"), app(null, "d")]);
  });

  test("drops what does not fit and never throws", () => {
    for (const raw of ["x", null, 5, {}, undefined]) expect(parseShared(raw)).toEqual([]);
    const bad = [null, 7, app("1", "a/b"), app("1", "x".repeat(156)), { ...app(), name: "a\nb" }, { ...app(), name: "n".repeat(61) },
      app("1".repeat(13)), { id: "c", name: "C", badge: 4 }, app("1\u0007")];
    expect(parseShared([...bad, app("1".repeat(12))])).toEqual([app("1".repeat(12))]);
    expect(parseShared(Array.from({ length: 5000 }, (_, i) => app("1", `id${i}`)))).toHaveLength(40);
  });
});

const PNG = "iVBORw0KGgo";
const png = (length: number) => PNG + "A".repeat(length - PNG.length);
const drawn = (id: string, icon = png(20), badge = "3"): SharedApp => ({ ...app(badge, id), icon });

describe("icons", () => {
  test("case 6: one that does not fit is dropped, its app and the others stay", () => {
    const bad = [png(16_385), `${PNG}!`, `${PNG}===`, "R0lGODlh", `x${PNG}`, 7, null, ""];
    const apps = [...bad.map((icon, i) => ({ ...app("1", `bad${i}`), icon })), drawn("good", png(16_384)), drawn("padded", `${PNG}=`)];
    expect(parseShared(apps)).toStrictEqual([...bad.map((_, i) => app("1", `bad${i}`)), drawn("good", png(16_384)), drawn("padded", `${PNG}=`)]);
  });

  test("case 6: the icons of one list have a limit together", () => {
    const full = Array.from({ length: 8 }, (_, i) => drawn(`a${i}`, png(16_384)));
    expect(parseShared([...full, drawn("over")])).toStrictEqual([...full, app("3", "over")]);
  });

  /** A watching line and what it was told. */
  const watching = () => {
    const a = box();
    const peer = hub.open("a", a.tell);
    peer.hear({ watch: true });
    return { ...a, peer };
  };

  test("cases 1-3: an icon travels once, a new app's alone, and numbers go without", () => {
    const { got } = watching();
    hub.own([drawn("a"), drawn("b")]);
    hub.own([drawn("a", png(20), "4"), drawn("b")]);
    hub.own([drawn("a", png(20), "4"), drawn("b"), drawn("c")]);
    expect(got).toStrictEqual([
      { badges: [drawn("a"), drawn("b")] },
      { badges: [app("4", "a"), app("3", "b")] },
      { badges: [app("4", "a"), app("3", "b"), drawn("c")] },
    ]);
  });

  test("case 4: an icon that became ready goes in one list, then nothing until the repeat", () => {
    const { got } = watching();
    hub.own([app()]);
    hub.own([drawn("a.b")]);
    hub.own([drawn("a.b")]);
    hub.own([app()]);
    expect(got).toStrictEqual([{ badges: [app()] }, { badges: [drawn("a.b")] }]);
    clock.pass(MIN);
    hub.own([drawn("a.b")]);
    expect(got.slice(2)).toStrictEqual([{ badges: [app()] }]);
  });

  test("after 5 minutes the icons go once more, in the next list made", () => {
    const { got, peer } = watching();
    const lists = [drawn("a"), app("1", "plain")];
    /** Time passes while both sides go on: the watch is repeated, `own` is called every 10 s. */
    const run = (ms: number) => {
      for (let t = 0; t < ms; t += 10 * SEC) {
        clock.pass(10 * SEC);
        peer.hear({ watch: true });
        hub.own(lists);
      }
    };
    hub.own(lists);
    run(5 * MIN - 10 * SEC);
    const bare = { badges: [app("3", "a"), app("1", "plain")] };
    expect(got).toStrictEqual([{ badges: lists }, bare, bare, bare, bare]);
    run(MIN + 10 * SEC);
    expect(got.slice(5)).toStrictEqual([{ badges: lists }, bare]);
  });

  test("case 5: a new watch and an app that came back get the icon again", () => {
    const { got, peer } = watching();
    hub.own([drawn("a")]);
    peer.hear({ watch: false });
    peer.hear({ watch: true });
    hub.own([]);
    hub.own([drawn("a")]);
    expect(got).toStrictEqual([{ badges: [drawn("a")] }, { badges: [drawn("a")] }, { badges: [] }, { badges: [drawn("a")] }]);
  });

  test("a heard icon stays while its app is in the lists of this link", () => {
    const peer = hub.open("a", () => {});
    const kept = () => hub.others()[0]!.apps;
    peer.hear({ badges: [drawn("a")] });
    peer.hear({ badges: [app("4", "a")] });
    expect(kept()).toStrictEqual([drawn("a", png(20), "4")]);
    peer.hear({ badges: [] });
    peer.hear({ badges: [app("4", "a")] });
    expect(kept()).toStrictEqual([app("4", "a")]);
  });
});

test("the hub's open fits OpenLink", () => {
  const open: OpenLink = hub.open;
  open("n", () => {}).close();
});

describe("watch", () => {
  test("others() asks every link at once and every 60 s, and says stop once", () => {
    const a = box();
    const b = box();
    hub.open("a", a.tell);
    hub.open("b", b.tell);
    expect(clock.pending()).toBe(0);
    hub.others();
    expect(a.got).toEqual([{ watch: true }]);
    expect(b.got).toEqual([{ watch: true }]);
    for (let i = 0; i < 6; i++) { clock.pass(10 * SEC); hub.others(); }
    expect(a.got).toEqual([{ watch: true }, { watch: true }]);
    clock.pass(30 * SEC);
    expect(a.got).toEqual([{ watch: true }, { watch: true }, { watch: false }]);
    clock.pass(60 * MIN);
    expect(a.got).toHaveLength(3);
    expect(clock.pending()).toBe(0);
  });

  test("a link opened while the card is open hears it at once", () => {
    hub.others();
    const a = box();
    hub.open("a", a.tell);
    expect(a.got).toEqual([{ watch: true }]);
  });

  test("a watch that is not repeated ends after 150 s", () => {
    const a = box();
    const dash = box();
    hub.dashboard(dash.tell);
    hub.open("a", a.tell).hear({ watch: true });
    expect(dash.got).toEqual([{ watch: false }, { watch: true }]);
    clock.pass(150 * SEC);
    expect(dash.got.at(-1)).toEqual({ watch: false });
    hub.own([app()]);
    expect(a.got).toEqual([]);
  });

  test("only `true` and `false` count, and one link's watch asks no other link", () => {
    const a = box();
    const b = box();
    const dash = box();
    const second = box();
    hub.dashboard(dash.tell);
    hub.dashboard(second.tell);
    const peer = hub.open("a", a.tell);
    hub.open("b", b.tell);
    peer.hear({ watch: "yes", badges: "lots" });
    expect(dash.got).toEqual([{ watch: false }]);
    peer.hear({ watch: true, badges: [app()] });
    peer.hear({ watch: false });
    expect(dash.got).toEqual([{ watch: false }, { watch: true }, { watch: false }]);
    expect(second.got).toEqual(dash.got);
    expect(a.got).toEqual([]);
    expect(b.got).toEqual([]);
  });
});

describe("own numbers", () => {
  test("the same list goes once and then every 60 s, a new one at once", () => {
    const a = box();
    const peer = hub.open("a", a.tell);
    peer.hear({ watch: true });
    for (let t = 0; t < 180; t += 10) {
      if (t % 100 === 0) peer.hear({ watch: true });
      hub.own([app()]);
      clock.pass(10 * SEC);
    }
    expect(a.got).toEqual([{ badges: [app()] }, { badges: [app()] }, { badges: [app()] }]);
    hub.own([app("4")]);
    expect(a.got.at(-1)).toEqual({ badges: [app("4")] });
  });

  test("a link that starts to watch gets only a list younger than 30 s", () => {
    hub.own([app()]);
    clock.pass(29 * SEC);
    const a = box();
    hub.open("a", a.tell).hear({ watch: true });
    expect(a.got).toEqual([{ badges: [app()] }]);
    clock.pass(SEC);
    const b = box();
    hub.open("b", b.tell).hear({ watch: true });
    expect(b.got).toEqual([]);
  });
});

describe("other Macs", () => {
  test("lists are newest first, survive a close and are gone after 30 min", () => {
    const first = hub.open("a", () => {}, "mac");
    first.hear({ badges: [app()] });
    clock.pass(SEC);
    hub.open("b", () => {}, "mac").hear({ badges: [app("8")] });
    first.close();
    expect(hub.others().map((m) => [m.name, m.apps[0]!.badge])).toEqual([["mac", "8"], ["mac", "3"]]);
    clock.pass(30 * MIN - SEC);
    expect(hub.others()).toHaveLength(1);
    clock.pass(SEC);
    expect(hub.others()).toEqual([]);
  });

  test("an empty list replaces the numbers at once", () => {
    const peer = hub.open("a", () => {});
    peer.hear({ badges: [app()] });
    peer.hear({ badges: [] });
    expect(hub.others()).toEqual([{ name: "a", at: clock.now(), apps: [] }]);
  });

  test("closing a replaced line leaves the new one alone", () => {
    const old = hub.open("a", () => {});
    const a = box();
    const dash = box();
    const next = hub.open("a", a.tell);
    next.hear({ watch: true, badges: [app()] });
    hub.dashboard(dash.tell);
    old.hear({ badges: [] });
    old.close();
    hub.own([app("1")]);
    expect(a.got).toEqual([{ badges: [app("1")] }]);
    expect(dash.got).toEqual([{ watch: true }]);
    expect(hub.others()[0]!.apps).toEqual([app()]);
  });
});

test("the voice hears of every line, also of one that was open before it, and its frames go beside the numbers", () => {
  const log: unknown[] = [];
  const a = box(), b = box();
  const first = hub.open("a", a.tell, "air");
  hub.onEars({
    open: (who, name, say) => { log.push(["open", who, name]); say({ ask: true }); },
    hear: (who, raw) => void log.push(["hear", who, raw]),
    close: (who) => void log.push(["close", who]),
  });
  first.hear({ ears: { screens: [] }, badges: [app()] });
  const again = hub.open("a", b.tell, "air"); // the line came back before the old one was gone
  first.hear({ ears: { started: "late" } });
  first.close();
  again.hear({ watch: false });
  again.close();
  expect(log).toEqual([["open", "a", "air"], ["hear", "a", { screens: [] }], ["close", "a"], ["open", "a", "air"], ["close", "a"]]);
  expect([a.got, b.got]).toEqual([[{ ears: { ask: true } }], [{ ears: { ask: true } }]]);
  expect(hub.others()[0]!.apps).toEqual([app()]);
});

test("after dispose no timer is left and nobody is told anything", () => {
  const a = box();
  const dash = box();
  hub.dashboard(dash.tell);
  const peer = hub.open("a", a.tell);
  hub.others();
  peer.hear({ watch: true });
  hub.dispose();
  const told = [a.got.length, dash.got.length];
  expect(clock.pending()).toBe(0);
  peer.hear({ watch: true });
  peer.close();
  hub.own([app()]);
  hub.others();
  hub.open("b", a.tell);
  hub.dashboard(dash.tell);
  clock.pass(60 * MIN);
  expect([a.got.length, dash.got.length]).toEqual(told);
  expect(clock.pending()).toBe(0);
});

const KEY = "k".repeat(32);
const role = (...ids: string[]): RoleRecord => ({ role: "node", nodeName: "office", protocol: 1, principals: ids.map((id) => ({ id, name: `${id}-mac`, addedAt: 1 })) });

function caller() {
  const pushed: HostEvent[] = [];
  const closers: (() => void)[] = [];
  const ctx: HandlerContext = { conn: {}, push: (e) => void pushed.push(e), onClose: (fn) => void closers.push(fn) };
  return { ctx, pushed, close: () => closers.forEach((fn) => fn()) };
}

const thrown = (fn: () => unknown): CliError => {
  try {
    fn();
  } catch (err) {
    return err as CliError;
  }
  throw new Error("did not throw");
};

describe("linkVerbs", () => {
  let current: RoleRecord | null;
  let verbs: ReturnType<typeof linkVerbs>;
  beforeEach(() => {
    current = role("p1");
    verbs = linkVerbs(hub, KEY, () => current);
  });

  test("a wrong or missing key is 403 on all three and opens nothing", () => {
    const c = caller();
    for (const key of ["wrong", undefined as unknown as string]) {
      expect(thrown(() => verbs["messages.follow"]({ key, principal: "p1" }, c.ctx)).exitCode).toBe(403);
      expect(thrown(() => verbs["messages.give"]({ key, apps: [app()] }, c.ctx)).exitCode).toBe(403);
      expect(thrown(() => verbs["messages.others"]({ key }, c.ctx)).exitCode).toBe(403);
    }
    expect(c.pushed).toEqual([]);
    expect(clock.pending()).toBe(0);
  });

  test("an unlisted principal is 403", () => {
    const c = caller();
    expect(thrown(() => verbs["messages.follow"]({ key: KEY, principal: "p2" }, c.ctx)).exitCode).toBe(403);
    expect(thrown(() => verbs["messages.give"]({ key: KEY, principal: "p2" }, c.ctx)).exitCode).toBe(403);
    current = null;
    expect(thrown(() => verbs["messages.follow"]({ key: KEY, principal: "p1" }, c.ctx)).exitCode).toBe(403);
  });

  test("a principal gives numbers under its role.json name, only on an open line", () => {
    const c = caller();
    const give = () => verbs["messages.give"]({ key: KEY, principal: "p1", watch: true, apps: [app()] }, c.ctx);
    expect(thrown(give).reason).toBe("conflict");
    verbs["messages.follow"]({ key: KEY, principal: "p1" }, c.ctx);
    expect(give()).toEqual({ ok: true });
    expect(verbs["messages.others"]({ key: KEY }, c.ctx)).toEqual({ devices: [{ name: "p1-mac", at: clock.now(), apps: [app()] }] });
    expect(c.pushed).toEqual([{ type: "messages", watch: true }]);
    c.close();
    expect(thrown(give).reason).toBe("conflict");
  });

  test("a principal taken off role.json gets nothing more", () => {
    const c = caller();
    verbs["messages.follow"]({ key: KEY, principal: "p1" }, c.ctx);
    current = role();
    hub.others();
    expect(c.pushed).toEqual([]);
  });

  test("the dashboard hears watch and gives this Mac's numbers, its watch ignored", () => {
    const dash = caller();
    const laptop = caller();
    verbs["messages.follow"]({ key: KEY }, dash.ctx);
    verbs["messages.follow"]({ key: KEY, principal: "p1" }, laptop.ctx);
    verbs["messages.give"]({ key: KEY, principal: "p1", watch: true }, laptop.ctx);
    verbs["messages.give"]({ key: KEY, watch: true, apps: [app("")] }, dash.ctx);
    expect(dash.pushed).toEqual([{ type: "messages", watch: false }, { type: "messages", watch: true }]);
    expect(laptop.pushed).toEqual([{ type: "messages", badges: [app("")] }]);
  });
});

const root = mkdtempSync(join(tmpdir(), "ml-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

posixOnly("unix socket").test("a held messages.follow does not slow the host's stop", async () => {
  const real = createLinkHub();
  const path = sockIn(join(root, "d"), "h.sock");
  const server = serveHost({ handlers: linkVerbs(real, KEY, () => null), path, log: () => {} });
  const lines: string[] = [];
  let closed = false;
  const read = lineReader((l) => lines.push(l));
  const sock = await Bun.connect({ unix: path, socket: { data: (_s, d) => void read(d), close: () => void (closed = true) } });
  sock.write(`${JSON.stringify({ id: "1", verb: "messages.follow", args: { key: KEY } })}\n`);
  for (let i = 0; i < 50 && lines.length < 2; i++) await Bun.sleep(2);
  expect(lines).toHaveLength(2);
  const from = performance.now();
  real.dispose();
  await server.stop();
  expect(performance.now() - from).toBeLessThan(100);
  for (let i = 0; i < 50 && !closed; i++) await Bun.sleep(2);
  expect(closed).toBe(true);
});
