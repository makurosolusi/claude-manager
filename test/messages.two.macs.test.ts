// A badge number's whole way between two Macs with the real parts joined (T-2609, step 2): dashboard watch, host hub on a
// real socket, supervisor, follow, hostLink, GET /api/messages. Faked are only the two Dock readers (the brokers) and ssh:
// `follow` runs in this process, its stdin and stdout piped to the child the supervisor "spawns".
import { afterEach, expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hostCall, hostStream } from "../src/host/host.client.ts";
import { serveHost } from "../src/host/host.socket.ts";
import type { MessagesAnswer, MessagesApp } from "../src/messages/messages.apps.ts";
import { createLinkHub, linkVerbs } from "../src/messages/messages.link.ts";
import { openNodesDb, principalId } from "../src/nodes/nodes.db.ts";
import { follow } from "../src/nodes/nodes.follow.ts";
import { hostLink } from "../src/nodes/nodes.follow.link.ts";
import { appendReport } from "../src/nodes/nodes.outbox.ts";
import { joinRole, readRole } from "../src/nodes/nodes.role.ts";
import { startSupervisor, type StreamChild } from "../src/nodes/nodes.supervisor.ts";
import { makeMessagesModule, makeOthers } from "../src/server/messages.api.ts";
import { startMessagesWatch } from "../src/server/messages.watch.ts";
import { readDashboardKey, writeDashboardKey } from "../src/telegram/telegram.dashkey.ts";
import { BASE, PORT, RW, TOKEN } from "./claude.fixture.ts";
import { posixOnly, sockIn } from "./test.platform.ts";

const TG = "ru.keepcoder.Telegram";
const WA = "net.whatsapp.WhatsApp";
const SLACK = "com.tinyspeck.slackmacgap";
const NAMES: Record<string, string> = { [TG]: "Telegram", [WA]: "WhatsApp", [SLACK]: "Slack" };
/** The read rhythm of the dashboard watch and the outbox poll of `follow`, shortened through their seams. */
const RHYTHM_MS = 10;
/** Each Mac's icon maker gives PNG bytes that name the Mac and the app. */
const iconOf = (mac: string, id: string) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, ...new TextEncoder().encode(`${mac} ${id}`)]);
const WAIT_MS = 3000;

async function until<T>(what: string, probe: () => T | Promise<T>): Promise<NonNullable<T>> {
  const end = performance.now() + WAIT_MS;
  for (;;) {
    const got = await probe();
    if (got) return got as NonNullable<T>;
    if (performance.now() > end) throw new Error(`timed out after ${WAIT_MS} ms: ${what}`);
    await Bun.sleep(5);
  }
}

/** Timers that only fire when the test moves their clock: the hubs' card and watch ends, the supervisor's retries. */
function manualTimers() {
  let t = 0;
  const all = new Set<{ at: number; fn: () => void }>();
  return {
    pending: () => all.size,
    set: (fn: () => void, ms: number) => {
      const timer = { at: t + ms, fn };
      all.add(timer);
      return () => void all.delete(timer);
    },
    advance(ms: number) {
      t += ms;
      for (const timer of [...all].sort((a, b) => a.at - b.at)) {
        if (timer.at <= t && all.delete(timer)) timer.fn();
      }
    },
  };
}

/** Real timers with every delay cut to the rhythm; counts the ones still set. */
function shortTimers() {
  const live = new Set<ReturnType<typeof setTimeout>>();
  return {
    pending: () => live.size,
    set: (fn: () => void, ms: number) => {
      const timer = setTimeout(() => (live.delete(timer), fn()), Math.min(ms, RHYTHM_MS));
      live.add(timer);
      return () => (clearTimeout(timer), void live.delete(timer));
    },
  };
}

/** One Mac: its own folder, dashboard key, hub behind a real host socket, fake Dock reader, dashboard watch and card. */
function makeMac(home: string, role: typeof readRole, who: string) {
  const icons = async (id: string) => iconOf(who, id);
  const keyPath = join(home, "telegram", "dashboard.key");
  const key = writeDashboardKey(keyPath);
  const hubTimers = manualTimers();
  const short = shortTimers();
  /** How far this hub's clock is ahead; moving it fires no timer. */
  const clock = { ahead: 0 };
  const path = sockIn(join(home, "s"), "h.sock");
  const logs: string[] = [];
  const startHost = () => {
    const hub = createLinkHub({ now: () => Date.now() + clock.ahead, setTimer: hubTimers.set });
    return { hub, server: serveHost({ handlers: linkVerbs(hub, key, role), path, log: (l) => logs.push(l) }) };
  };
  let host = startHost();
  const call: typeof hostCall = (req, opts) => hostCall(req, { ...opts, path });
  const stream: typeof hostStream = (req, opts) => hostStream(req, { ...opts, path });
  const readKey = () => readDashboardKey(keyPath);

  const dock = { on: true, reads: 0, badges: {} as Record<string, string> };
  const broker = {
    enabled: () => dock.on,
    view: () => ({ state: "ready" }),
    badges: async () => {
      dock.reads++;
      return { apps: Object.entries(dock.badges).map(([id, badge]) => ({ id, name: NAMES[id]!, badge, social: false })), unread: [] };
    },
  };
  const answer = async (mod: ReturnType<typeof makeMessagesModule>) => {
    const req = new Request(`${BASE}/api/messages`, { headers: { "x-cm-token": TOKEN } });
    const res = (await mod.read(undefined as never, new URL(req.url), req, RW, PORT)) as Response;
    expect(res.status).toBe(200);
    return (await res.json()) as MessagesAnswer;
  };
  const card = makeMessagesModule(broker as never, async () => 0, "darwin", Date.now, icons, makeOthers(call, readKey));
  // The watch reads what the product's reader says. That reader is not exported, so it is asked through a module without
  // other Macs; its clock jumps past the 5 s a reading is reused, as the real 10 s rhythm does.
  let later = Date.now();
  const own = makeMessagesModule(broker as never, async () => 0, "darwin", () => (later += 10_000), undefined, async () => []);

  /** What the host told this dashboard: a card is wanted elsewhere, or no longer. */
  const told: boolean[] = [];
  const stopWatch = startMessagesWatch({
    read: () => answer(own),
    call,
    stream: (req, opts) => stream(req, { ...opts, onEvent: (e) => { if (e.type === "messages" && typeof e.watch === "boolean") told.push(e.watch); opts.onEvent(e); } }),
    readKey,
    icon: icons,
    after: (ms, fn) => short.set(fn, ms),
  });

  const icon = async (id: string) => {
    const req = new Request(`${BASE}/api/messages/icon?id=${id}`, { headers: { "sec-fetch-site": "same-origin" } });
    return (await card.read(undefined as never, new URL(req.url), req, RW, PORT)) as Response;
  };

  return {
    icon, hubTimers, clock, short, call, stream, readKey, dock, told, logs, stopWatch,
    get hub() { return host.hub; },
    get server() { return host.server; },
    /** The host goes and a new one, which remembers nothing, takes its socket. */
    async restartHost() {
      await host.server.stop();
      host.hub.dispose();
      host = startHost();
    },
    /** The open card asks once. */
    rows: async () => (await answer(card)).apps,
    /** The open card asks until this app's row satisfies `want`. */
    row: (id: string, what: string, want: (row: MessagesApp) => boolean = () => true) =>
      until(`${NAMES[id]} ${what}`, async () => (await answer(card)).apps.find((a) => a.id === id && want(a))),
  };
}

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

/** The laptop follows the office: two Macs, the supervisor on the laptop and `follow` for each child it spawns. */
function world(badges: { office?: Record<string, string>; laptop?: Record<string, string> } = {}) {
  const root = mkdtempSync(join(tmpdir(), "tm-"));
  const officeHome = join(root, "o");
  const laptopHome = join(root, "l");
  // The office is the node: its role file and outbox are found through the app dir. The laptop's parts get explicit paths.
  const before = process.env.CLAUDE_MANAGER_HOME;
  process.env.CLAUDE_MANAGER_HOME = officeHome;

  const laptopDb = openNodesDb(join(laptopHome, "nodes", "nodes.db"));
  laptopDb.run("INSERT INTO nodes (name, alias, addedAt) VALUES ('office','office-ssh',1)");
  joinRole("office-mac", { id: principalId(laptopDb), name: "air-malik" });
  const officeDb = openNodesDb();
  const office = makeMac(officeHome, readRole, "office");
  const laptop = makeMac(laptopHome, () => null, "laptop");
  Object.assign(office.dock.badges, badges.office);
  Object.assign(laptop.dock.badges, badges.laptop);

  const followShort = shortTimers();
  // `follow` leaves the sleep it no longer waits for (a frame woke it) to run out by itself, so these are waited for.
  const naps = shortTimers();
  const errors: unknown[] = [];
  const running: Promise<void>[] = [];
  const children: { die(code: number): void }[] = [];

  function spawn(argv: string[]): StreamChild {
    const arg = (flag: string) => new RegExp(`'${flag}' '([^']*)'`).exec(argv.at(-1)!)?.[1];
    const queue: string[] = [];
    let wake: (() => void) | undefined;
    let dead = false;
    let out!: ReadableStreamDefaultController<Uint8Array>;
    let err!: ReadableStreamDefaultController<Uint8Array>;
    const stdout = new ReadableStream<Uint8Array>({ start: (c) => void (out = c) });
    const stderr = new ReadableStream<Uint8Array>({ start: (c) => void (err = c) });
    const exit = Promise.withResolvers<number>();
    const die = (code: number) => {
      if (dead) return;
      dead = true;
      wake?.();
      out.close();
      err.close();
      exit.resolve(code);
    };
    const stdin: AsyncIterable<string> = {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          if (queue.length) yield queue.shift()!;
          else if (dead) return;
          else await new Promise<void>((r) => (wake = r));
        }
      },
    };
    running.push(follow(officeDb, { since: Number(arg("--since")), instance: arg("--instance"), principalId: arg("--principal"), role: readRole() }, {
      write: (line) => {
        if (dead) throw Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
        out.enqueue(new TextEncoder().encode(line));
      },
      stdin,
      now: Date.now,
      sleep: (ms) => new Promise((r) => void naps.set(r, ms)),
      link: hostLink({ stream: office.stream, call: office.call, readKey: office.readKey, setTimer: followShort.set }),
    }).catch((e: unknown) => void errors.push(e)));
    children.push({ die });
    return {
      stdin: { write: (s: string) => { if (!dead) { queue.push(...s.split("\n").filter(Boolean)); wake?.(); } } },
      stdout,
      stderr,
      exited: exit.promise,
      kill: () => die(143),
    };
  }

  const supTimers = manualTimers();
  const supervisor = startSupervisor({
    db: laptopDb, nodes: () => [{ name: "office", alias: "office-ssh" }], spawn, link: laptop.hub.open, setTimer: supTimers.set, random: () => 0.5,
  });

  closers.push(async () => {
    office.stopWatch();
    laptop.stopWatch();
    supervisor.dispose();
    await Promise.all(running);
    office.hub.dispose();
    laptop.hub.dispose();
    await office.server.stop();
    await laptop.server.stop();
    officeDb.close();
    laptopDb.close();
    if (before === undefined) delete process.env.CLAUDE_MANAGER_HOME;
    else process.env.CLAUDE_MANAGER_HOME = before;
    rmSync(root, { recursive: true, force: true });
    expect(errors).toEqual([]);
    await until("the last naps of follow run out", () => naps.pending() === 0);
    // Nothing is left set once everything was stopped.
    const left = Object.entries({ officeHub: office.hubTimers, laptopHub: laptop.hubTimers, supervisor: supTimers, officeWatch: office.short, laptopWatch: laptop.short, follow: followShort });
    expect(left.filter(([, t]) => t.pending()).map(([who, t]) => `${who}: ${t.pending()}`)).toEqual([]);
  });

  return { office, laptop, officeDb, laptopDb, supervisor, supTimers, children };
}

const theirs = (id: string, badge: string, name: string): MessagesApp => ({ id, name: NAMES[id]!, badge, count: Number(badge), from: { name, since: null, icon: true } });
const two = posixOnly("unix socket");

two.test("1: the laptop's Telegram appears on the office card", async () => {
  const { office } = world({ laptop: { [TG]: "2" } });
  await office.rows();
  expect(await office.row(TG, "appears")).toEqual(theirs(TG, "2", "air-malik"));
});

two.test("10: the office card serves the laptop's icon for the app it does not have", async () => {
  const { office, laptop } = world({ laptop: { [TG]: "2" } });
  await office.row(TG, "appears with its icon", (a) => a.from?.icon === true);
  laptop.dock.badges[TG] = "5"; // a later list comes without the icon
  await office.row(TG, "turns 5 and keeps its icon", (a) => a.count === 5 && a.from?.icon === true);
  const res = await office.icon(TG);
  expect(res.status).toBe(200);
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(iconOf("laptop", TG));
});

two.test("12: a restarted office host gets the icon again once 5 minutes are over", async () => {
  const { office, laptop } = world({ laptop: { [TG]: "2" } });
  await office.row(TG, "appears with its icon", (a) => a.from?.icon === true);
  await office.restartHost();
  // The laptop's line lives on. Its number keeps changing until a list reaches the new host: still without the icon.
  let badge = 2;
  const back = await until("Telegram comes back", async () => {
    laptop.dock.badges[TG] = String(++badge);
    return (await office.rows()).find((a) => a.id === TG);
  });
  expect(back.from?.icon).toBeFalsy();
  laptop.clock.ahead = 5 * 60_000; // the next list is due, and so are the icons
  await office.row(TG, "has its icon again", (a) => a.from?.icon === true);
});

two.test("11: nothing unread on the laptop is no badge on the office card, never an unreadable one", async () => {
  const { office, laptop } = world({ laptop: { [WA]: "" } });
  const shows = async (badge: string, count: number | null) =>
    expect(await office.row(WA, `shows "${badge}"`, (a) => a.badge === badge)).toMatchObject({ badge, count });
  await shows("", null);
  laptop.dock.badges[WA] = "3";
  await shows("3", 3);
  laptop.dock.badges[WA] = "";
  await shows("", null);
});

two.test("2: a new number on the laptop reaches the open office card", async () => {
  const { office, laptop } = world({ laptop: { [TG]: "2" } });
  await office.row(TG, "appears");
  laptop.dock.badges[TG] = "5";
  expect(await office.row(TG, "turns 5", (a) => a.count === 5)).toEqual(theirs(TG, "5", "air-malik"));
});

two.test("3: an app on both Macs is one row with the higher number and no other Mac's name", async () => {
  const { office } = world({ office: { [WA]: "1" }, laptop: { [WA]: "4" } });
  await office.row(WA, "shows 4", (a) => a.count === 4);
  expect(await office.rows()).toEqual([{ id: WA, name: "WhatsApp", badge: "4", count: 4 }]);
});

two.test("4: when the office card closes, the laptop stops reading its Dock", async () => {
  const { office, laptop } = world({ laptop: { [TG]: "2" } });
  await office.row(TG, "appears");
  const open = laptop.dock.reads;
  await until("the laptop keeps reading while the card is open", () => laptop.dock.reads >= open + 3);
  office.hubTimers.advance(30_000); // the card was not asked for this long
  await until("the laptop's dashboard is told to stop", () => laptop.told.at(-1) === false);
  const stopped = laptop.dock.reads;
  await Bun.sleep(5 * RHYTHM_MS); // several reading periods
  expect(laptop.dock.reads).toBe(stopped);
  expect(laptop.short.pending()).toBe(0); // no further reading is planned
});

two.test("5: mouse and keyboard off on the laptop takes its rows off the office card", async () => {
  const { office, laptop } = world({ office: { [WA]: "1" }, laptop: { [TG]: "2" } });
  await office.row(TG, "appears");
  laptop.dock.on = false;
  await until("the laptop's rows leave", async () => !(await office.rows()).some((a) => a.from));
  expect(await office.rows()).toEqual([{ id: WA, name: "WhatsApp", badge: "1", count: 1 }]);
});

two.test("6: the other way, the office's Slack appears on the laptop card", async () => {
  const { laptop } = world({ office: { [SLACK]: "1" } });
  await laptop.rows();
  expect(await laptop.row(SLACK, "appears")).toEqual(theirs(SLACK, "1", "office"));
});

two.test("7: a report filed while numbers flow arrives on the laptop once", async () => {
  const { office, laptop, officeDb, laptopDb } = world({ laptop: { [TG]: "2" } });
  await office.row(TG, "appears");
  const report = appendReport(officeDb, { kind: "alert", title: "disk full" });
  const filed = () => laptopDb.query<{ id: string }, []>("SELECT id FROM inbox").all();
  await until("the report arrives", () => filed().length);
  await until("the laptop's ack reaches the office", () => officeDb.query<{ ackedRowid: number }, []>("SELECT ackedRowid FROM followers").get()?.ackedRowid === report.rowid);
  laptop.dock.badges[TG] = "5"; // more envelopes and lines pass after it
  await office.row(TG, "turns 5", (a) => a.count === 5);
  expect(filed()).toEqual([{ id: report.id }]);
});

two.test("8: the stream dies and comes back, numbers flow again both ways", async () => {
  const { office, laptop, supervisor, supTimers, children } = world({ office: { [SLACK]: "1" }, laptop: { [TG]: "2" } });
  await office.row(TG, "appears");
  children[0]!.die(255);
  await until("the supervisor backs off", () => supervisor.states()[0]?.state === "backoff");
  laptop.dock.badges[TG] = "7";
  supTimers.advance(10_000);
  expect(children).toHaveLength(2);
  expect(await office.row(TG, "turns 7", (a) => a.count === 7)).toEqual(theirs(TG, "7", "air-malik"));
  await laptop.row(SLACK, "appears on the laptop over the new stream");
});

two.test("9: with the office host's socket stopped, the office card still answers with its own apps", async () => {
  const { office, laptop } = world({ office: { [WA]: "1" }, laptop: { [TG]: "2" } });
  await office.row(TG, "appears");
  await laptop.row(WA, "appears on the laptop, so the office's dashboard reads for it");
  const open = office.dock.reads;
  await until("the office keeps reading for the laptop", () => office.dock.reads >= open + 3);
  await office.server.stop();
  const from = performance.now();
  expect(await office.rows()).toEqual([{ id: WA, name: "WhatsApp", badge: "1", count: 1 }]);
  expect(performance.now() - from).toBeLessThan(1500);
  // The watch and the node's line to the host have both lost it and keep retrying; nothing they do then may throw.
  await Bun.sleep(3 * RHYTHM_MS);
  const reads = office.dock.reads;
  await Bun.sleep(5 * RHYTHM_MS);
  expect(office.dock.reads).toBe(reads);
});
