import { afterEach, describe, expect, test } from "bun:test";
import type { MessageTurn } from "../src/host/manager.message.ts";
import { sendText } from "../src/peers/peers.chat.actions.ts";
import { humanSender, managerSender, openAndSend, postMessage } from "../src/peers/peers.chat.ts";
import { AUTO_TURN_LIMIT, RATE_WINDOW_MS, type ChatCtx, type ChatMsg, type LocalManager } from "../src/peers/peers.chat.types.ts";
import { deskRecover, deskTick, type DeskCtx } from "../src/peers/peers.desk.ts";
import { directTick } from "../src/peers/peers.direct.ts";
import type { ManagerRecord } from "../src/host/manager.record.ts";
import { buildDirectory, cacheDirectory, localManagers } from "../src/peers/peers.directory.ts";
import { peersTick } from "../src/peers/peers.host.ts";
import { ensureIdentity } from "../src/peers/peers.identity.ts";
import { pollOnce } from "../src/peers/peers.inbox.ts";
import { createInvite, joinLink } from "../src/peers/peers.invite.ts";
import { acceptDevice } from "../src/peers/peers.link.ts";
import { changeSettings, reviewAct, reviewList } from "../src/peers/peers.review.command.ts";
import { DIRECT_TURNS_PER_HOUR, enqueue, getReview, raiseAsk, saveMessageSettings } from "../src/peers/peers.review.ts";
import { newId, openThread, readThread } from "../src/peers/peers.thread.ts";
import { UNABLE_RETRY_MS } from "../src/peers/peers.waiting.ts";
import { cleanSetups, setup, type Setup } from "./peers.direct.helpers.ts";
import { cleanDirs, makeDevice, startRelay } from "./peers.link.helpers.ts";
import { useTempHome } from "./test.home.ts";

// What waits in the Inbox although nobody has to decide on it (#323): a friend's answer to Central, messages from before direct delivery, and what the hourly limit held back.

useTempHome();
const dirs: string[] = [];
const closers: (() => void)[] = [];
afterEach(() => { cleanSetups(); for (const c of closers.splice(0)) c(); cleanDirs(dirs); });

/** Central (or the owner) writes in `thread`, as this device stores it. */
const write = (s: Setup, thread: string, who: "central" | "owner" | "desk") =>
  postMessage(s.ctx, s.db, thread, who === "owner" ? humanSender(s.me) : managerSender(s.me, s.managers[0]!), "salam", undefined, who === "desk" ? "desk" : undefined);
/** As a version before direct delivery left it: waiting, no ask, and the work row already closed. */
const leftWaiting = (s: Setup, m: ChatMsg, desk: string | null = null) => {
  s.db.query("UPDATE review SET state = 'waiting', desk = ?, decided_at = NULL, decided_by = NULL WHERE msg_id = ?").run(desk, m.id);
  s.db.query("UPDATE work SET done = 1 WHERE msg_id = ?").run(m.id);
};
const texts = (s: Setup) => s.turns.map((t) => t.m.text);

describe("Central and a friend", () => {
  test("a conversation the friend started: Central's own words open it, a reply the owner wrote himself doesn't", async () => {
    for (const who of ["central", "owner"] as const) {
      const s = await setup({ central: true });
      s.host.act = s.reply("waalaikum salam");
      const first = s.send({ text: "salam" });
      await s.tick();
      expect(s.turns).toEqual([]);
      await write(s, first.thread, who);
      await s.tick();
      // Written after it: the first one never goes to Central. It still waits, unless the owner answered it himself.
      expect([who, s.turns.length, s.row(first)?.state]).toEqual([who, 0, who === "owner" ? "direct" : "waiting"]);
      const next = s.send({ text: "kabar baik", thread: first.thread });
      await s.tick();
      expect(s.runs).toEqual([]);
      if (who === "owner") {
        expect(s.turns).toEqual([]);
        expect(s.row(next)).toMatchObject({ state: "waiting", held: "first" });
        continue;
      }
      expect(s.turns.map((t) => [t.id, t.m.msgs.map((x) => x.id)])).toEqual([["m1", [next.id]]]);
      expect(s.row(next)).toMatchObject({ state: "direct", desk: "manager" });
      expect(texts(s)[0]).not.toContain("> salam");
    }
  });

  test("the owner's Send to Central opens a conversation the friend started, also when Central wrote nothing back", async () => {
    const s = await setup({ central: true });
    const first = s.send();
    await s.tick();
    await reviewAct(s.ctx, s.db, "message", { device: s.friend.deviceId, msg: first.id });
    await s.tick();
    expect(s.turns).toHaveLength(1);
    const next = s.send({ thread: first.thread });
    await s.tick();
    expect(s.turns.map((t) => t.m.msgs.map((x) => x.id))).toEqual([[first.id], [next.id]]);
  });

  test("a conversation the owner or Central started is open from its first answer", async () => {
    for (const who of ["central", "owner"] as const) {
      const s = await setup({ central: true });
      const from = who === "owner" ? humanSender(s.me) : managerSender(s.me, s.managers[0]!);
      const t = openThread(s.db, from.handle, [s.fox, s.web], "salam");
      await postMessage(s.ctx, s.db, t.id, from, "salam");
      const m = s.send({ thread: t.id });
      await s.tick();
      expect([who, s.turns.map((x) => x.m.msgs.map((y) => y.id))]).toEqual([who, [[m.id]]]);
    }
  });

  test("an automatic reply, and another manager's words, open nothing", async () => {
    const s = await setup({ central: true });
    const m = s.send();
    await s.tick();
    await write(s, m.thread, "desk");
    s.db.query("INSERT INTO members (thread_id, handle) VALUES (?, ?)").run(m.thread, s.api);
    await postMessage(s.ctx, s.db, m.thread, managerSender(s.me, s.managers[1]!), "from another manager");
    const next = s.send({ thread: m.thread });
    await s.tick();
    expect(s.turns).toEqual([]);
    expect(s.row(next)).toMatchObject({ state: "waiting", held: "first" });
  });

  test("no automatic reply in Central's name: it can't take it, or the switch is off; both wait for the owner, told once", async () => {
    for (const how of ["unable", "off"] as const) {
      const s = await setup({ central: true, ...(how === "off" ? { perms: { direct: false } } : {}) });
      const first = s.send();
      await write(s, first.thread, "central");
      if (how === "unable") s.host.refuse = "unable";
      const m = s.send({ thread: first.thread });
      s.kinds.length = 0;
      for (let i = 0; i < 3; i++) await s.tick();
      await deskRecover(s.ctx, s.db); // a host restart looks again, without a second notice
      await s.tick();
      expect([how, s.turns.length, s.runs.length]).toEqual([how, 0, 0]);
      expect(s.row(m)).toMatchObject({ state: "waiting", held: how === "unable" ? "unable" : null });
      expect(s.kinds.filter((k) => k === "request")).toHaveLength(2); // one for each of the two messages
      if (how !== "unable") continue;
      delete s.host.refuse;
      await s.tick();
      expect(s.turns).toEqual([]);
      await deskRecover(s.ctx, s.db);
      await s.tick();
      expect(s.turns).toHaveLength(1);
    }
  });

  /** Central refused `m`, an answer to its own words. */
  const refused = async (shut?: true) => {
    const s = await setup({ central: true });
    if (shut) s.managers[0]!.shut = true;
    const now = Date.now();
    const first = s.send();
    await write(s, first.thread, "central");
    s.host.refuse = "unable";
    let tries = 0;
    const give = s.ctx.message!;
    s.ctx.message = (...a) => (tries++, give(...a));
    const m = s.send({ thread: first.thread });
    await s.tick(now);
    s.kinds.length = 0;
    expect([tries, s.row(m)?.held]).toEqual([1, "unable"]);
    return { s, m, now, tries: () => tries };
  };

  test("what Central couldn't take is tried again every 15 minutes, costs no turn of the hour and is told once", async () => {
    const { s, m, now, tries } = await refused();
    const used = () => (s.db.query("SELECT COUNT(*) AS n FROM rate WHERE key LIKE 'direct:%'").get() as { n: number }).n;
    const before = used();
    await s.tick(now + UNABLE_RETRY_MS - 1);
    expect(tries()).toBe(1);
    await s.tick(now + UNABLE_RETRY_MS);
    await s.tick(now + UNABLE_RETRY_MS + 1000);
    expect([tries(), s.row(m)?.held, used(), s.kinds]).toEqual([2, "unable", before, []]);
    delete s.host.refuse;
    for (const t of [2, 3, 4]) await s.tick(now + t * UNABLE_RETRY_MS);
    expect(s.turns.map((t) => t.m.msgs.map((x) => x.id))).toEqual([[m.id]]);
  });

  test("and at once when Central's state changes to one that can take a turn, not when it merely stays or closes", async () => {
    const { s, m, now, tries } = await refused(true);
    await s.tick(now + 1000);
    expect(tries()).toBe(1);
    delete s.host.refuse;
    delete s.managers[0]!.shut;
    await s.tick(now + 2000);
    expect(s.turns.map((t) => t.m.msgs.map((x) => x.id))).toEqual([[m.id]]);
    const open = await refused();
    open.s.managers[0]!.shut = true;
    await open.s.tick(open.now + 1000);
    expect(open.tries()).toBe(1);
  });

  test("a manager in a terminal, exited or on an unattended machine can't take a turn", () => {
    const rec = (o: object) => ({ id: "x", label: "home-x", cwd: "/w/x", status: "waiting", mode: "chat", ...o }) as unknown as ManagerRecord;
    expect(localManagers([rec({}), rec({ mode: "terminal" }), rec({ status: "exited" }), rec({ unattended: true })]).map((m) => m.shut ?? false)).toEqual([false, true, true, true]);
  });
});

describe("messages left waiting", () => {
  test("go to their manager in one turn per conversation, with the time they were written, each once, over a restart too", async () => {
    const s = await setup();
    const day = Date.now() - 26 * 3_600_000;
    const a = s.send({ text: "one" }, day), b = s.send({ text: "two", thread: a.thread }, day + 1000), c = s.send({ text: "other" }, day);
    leftWaiting(s, a);
    leftWaiting(s, b, "off");
    leftWaiting(s, c);
    for (let i = 0; i < 4; i++) await s.tick();
    expect(s.turns.map((t) => t.m.msgs.map((m) => m.id))).toEqual([[a.id, b.id], [c.id]]);
    expect(texts(s)[0]).toContain(`written ${new Date(day).toLocaleDateString("sv-SE")}`);
    expect([a, b, c].map((m) => s.row(m)?.desk)).toEqual(["manager", "manager", "manager"]);
    await deskRecover(s.ctx, s.db);
    await s.tick();
    expect(s.turns).toHaveLength(2);
  });

  test("the host died in the turn: not given again", async () => {
    const s = await setup();
    const m = s.send();
    leftWaiting(s, m);
    s.host.refuse = "busy";
    await s.tick();
    expect(s.row(m)).toMatchObject({ state: "direct", desk: null });
    s.db.query("UPDATE work SET done = 1").run();
    s.db.query("UPDATE review SET desk = 'manager-running'").run();
    delete s.host.refuse;
    await deskRecover(s.ctx, s.db);
    await s.tick();
    await s.tick();
    expect(s.turns).toEqual([]);
    expect(s.row(m)).toMatchObject({ desk: "failed" });
  });

  test("the switch turned on later lets them in, off keeps them", async () => {
    const s = await setup();
    changeSettings(s.db, { direct: false });
    const m = s.send();
    leftWaiting(s, m);
    await s.tick();
    expect(s.turns).toEqual([]);
    expect(s.row(m)).toMatchObject({ state: "waiting" });
    changeSettings(s.db, { direct: true });
    await s.tick();
    expect(s.turns).toHaveLength(1);
  });

  test("stay as they are: a request, one the manager had, decided, expired, limited, an automatic one, a friend's first to Central", async () => {
    const s = await setup();
    const cases: [string, (m: ChatMsg) => unknown][] = [
      ["ask", (m) => { s.db.query("UPDATE review SET state = 'direct' WHERE msg_id = ?").run(m.id); raiseAsk(s.db, s.friend.deviceId, m.id, "fix it"); }],
      ["had it", (m) => leftWaiting(s, m, "manager")], ["failed", (m) => leftWaiting(s, m, "failed")],
      ["no", (m) => reviewAct(s.ctx, s.db, "reject", { device: s.friend.deviceId, msg: m.id })],
      ["expired", (m) => s.db.query("UPDATE review SET expires_at = 1 WHERE msg_id = ?").run(m.id)],
      ["limited", (m) => s.db.query("UPDATE review SET state = 'limited' WHERE msg_id = ?").run(m.id)],
    ];
    for (const [, change] of cases) {
      const m = s.send();
      leftWaiting(s, m);
      await change(m);
      s.db.query("DELETE FROM rate").run(); // only one thing is tried at a time
    }
    leftWaiting(s, s.send({ data: { auto: true } }));
    await s.tick();
    expect([s.turns, s.runs, s.wakes]).toEqual([[], [], []]);
  });

  test("the owner decided between the queue and the turn: his word stands", async () => {
    const s = await setup();
    const m = s.send();
    leftWaiting(s, m);
    s.host.refuse = "busy";
    await s.tick();
    await reviewAct(s.ctx, s.db, "reject", { device: s.friend.deviceId, msg: m.id });
    delete s.host.refuse;
    await s.tick();
    expect(s.turns).toEqual([]);
    expect(s.row(m)).toMatchObject({ state: "rejected", decidedBy: "owner" });
  });

  test("one the owner has answered himself since is handled: no turn, also when it was queued already; a request still waits", async () => {
    const s = await setup();
    const a = s.send({ text: "answered by hand" });
    leftWaiting(s, a, "off");
    await write(s, a.thread, "owner");
    const b = s.send({ text: "queued behind other work" }), c = s.send({ text: "do it" }), d = s.send({ text: "his words came before", thread: a.thread });
    raiseAsk(s.db, s.friend.deviceId, c.id, "fix it");
    s.db.query("UPDATE work SET done = 1 WHERE msg_id = ?").run(c.id);
    leftWaiting(s, b);
    leftWaiting(s, d);
    s.host.refuse = "busy";
    await s.tick();
    expect(s.row(b)).toMatchObject({ state: "direct", desk: null });
    await write(s, b.thread, "owner");
    await write(s, c.thread, "owner");
    await s.tick();
    delete s.host.refuse;
    await s.tick();
    expect(s.turns.map((t) => t.m.msgs.map((x) => x.id))).toEqual([[d.id]]);
    expect([a, b].map((m) => s.row(m))).toEqual([a, b].map(() => expect.objectContaining({ state: "direct", desk: "quiet", held: null })));
    expect(reviewList(s.db).map((r) => r.msgId)).toEqual([c.id]);
    expect(s.runs).toEqual([]);
  });

  test("the gate still holds: stop all, talk off, a paused manager or conversation, and they go once it opens", async () => {
    const s = await setup();
    const m = s.send();
    leftWaiting(s, m);
    const blocks: [() => unknown, () => unknown][] = [
      [() => saveMessageSettings(s.db, { stopAll: true }), () => saveMessageSettings(s.db, { stopAll: false })],
      [() => saveMessageSettings(s.db, { talk: false }), () => saveMessageSettings(s.db, { talk: true })],
      [() => { s.ctx.paused = () => true; }, () => { s.ctx.paused = () => false; }],
      [() => s.db.query("UPDATE threads SET auto_turns = ?").run(AUTO_TURN_LIMIT), () => s.db.query("UPDATE threads SET auto_turns = 0").run()],
    ];
    for (const [close, open] of blocks) {
      await close();
      await s.tick();
      expect(s.turns).toEqual([]);
      expect(s.row(m)).toMatchObject({ state: "waiting" });
      await open();
    }
    await s.tick();
    expect(s.turns).toHaveLength(1);
  });
});

describe("the hourly limit", () => {
  test("holds a message back until the hour is over, quietly and with the time, then it goes in by itself", async () => {
    const s = await setup();
    const start = Date.now(), thread = newId();
    const sent = Array.from({ length: DIRECT_TURNS_PER_HOUR + 2 }, (_, i) => s.send({ thread }, start + i));
    const late = sent.slice(DIRECT_TURNS_PER_HOUR);
    await s.tick(start + 1000);
    expect(s.turns).toHaveLength(1);
    expect(late.map((m) => s.row(m))).toEqual(late.map(() => expect.objectContaining({ state: "waiting", held: "limit" })));
    expect(s.kinds).not.toContain("request");
    expect(reviewList(s.db).map((r) => r.heldUntil)).toEqual([start + RATE_WINDOW_MS, start + RATE_WINDOW_MS]);
    await s.tick(start + RATE_WINDOW_MS - 1);
    expect(s.turns).toHaveLength(1);
    await s.tick(start + RATE_WINDOW_MS + 1);
    expect(s.turns.map((t) => t.m.msgs.length)).toEqual([DIRECT_TURNS_PER_HOUR, 2]);
  });

  test("counts for old messages too: ten conversations in the first hour, the rest after it", async () => {
    const s = await setup();
    const now = Date.now();
    for (let i = 0; i < DIRECT_TURNS_PER_HOUR + 1; i++) {
      s.db.query("DELETE FROM rate").run(); // they arrived over days
      leftWaiting(s, s.send({ text: `old ${i}` }));
    }
    s.db.query("DELETE FROM rate").run();
    for (let i = 0; i < DIRECT_TURNS_PER_HOUR + 3; i++) await s.tick(now);
    expect(s.turns).toHaveLength(DIRECT_TURNS_PER_HOUR);
    expect(reviewList(s.db)).toEqual([expect.objectContaining({ held: "limit", heldUntil: now + RATE_WINDOW_MS })]);
    await s.tick(now + RATE_WINDOW_MS + 1);
    expect(s.turns).toHaveLength(DIRECT_TURNS_PER_HOUR + 1);
  });

  test("a message on arrival keeps its reason in the queue", async () => {
    const s = await setup();
    const thread = s.send().thread, id = newId();
    enqueue(s.db, { from: s.friend.deviceId, id, thread, target: s.web, perms: null, directOver: true });
    expect(getReview(s.db, s.friend.deviceId, id)).toMatchObject({ state: "waiting", held: "limit" });
  });
});

test("two devices, the owner's case: Central writes, the friend's manager answers, and Central gets the answer with no click", async () => {
  const relay = startRelay();
  closers.push(relay.close);
  const office = await makeDevice("office", relay.url, dirs), home = await makeDevice("home", relay.url, dirs);
  await joinLink(home.ctx, home.db, (await createInvite(office.ctx, office.db)).link);
  await pollOnce(office.ctx, office.db);
  const me = await ensureIdentity(home.dir), them = await ensureIdentity(office.dir);
  acceptDevice(office.db, me.deviceId);
  const worm: LocalManager = { id: "c", label: "home-central", call: "worm", animal: "worm", project: "central", status: "waiting", central: true };
  const peacock: LocalManager = { id: "p", label: "office-site", call: "peacock", animal: "peacock", project: "site", status: "waiting" };
  cacheDirectory(home.db, them.deviceId, buildDirectory(them, [peacock], false));

  const turns: MessageTurn[] = [], desks: unknown[] = [];
  const ctx: DeskCtx = {
    ...home.ctx, managers: () => [worm], inject: async () => "turn", claudeBin: "/x/claude", model: () => "haiku", log: () => undefined,
    run: async (argv) => (desks.push(argv), { code: 1, stdout: "", stderr: "" }),
    message: async (_id, m, started) => { started(); turns.push(m); return "answered"; },
  };
  const running = new Set<string>();
  const round = async () => {
    await peersTick(ctx as ChatCtx, { lastSync: 0 }, 0);
    await Promise.all(await directTick(ctx, home.db, running));
    await deskTick(ctx, home.db);
  };

  const { thread } = await openAndSend(home.ctx, home.db, [worm], managerSender(me, worm), [`${them.deviceId}/office-site`], "Salam dari office", "Salam dari office");
  await pollOnce(office.ctx, office.db);
  expect(readThread(office.db, thread.id, them.deviceId).map((m) => m.text)).toEqual(["Salam dari office"]);
  await sendText(office.ctx, office.db, managerSender(them, peacock), thread.id, "Waalaikum salam, Worm");
  for (let i = 0; i < 3; i++) await round();
  expect(turns).toHaveLength(1);
  expect(turns[0]!.text).toContain("Waalaikum salam, Worm");
  expect(reviewList(home.db)).toEqual([]);
  expect(desks).toEqual([]);

  // A conversation the friend starts with Central waits, and nothing tells the friend why.
  const heard = () => (office.db.query("SELECT COUNT(*) AS n FROM messages WHERE from_device = ? AND json_extract(body, '$.k') = 'msg'").get(me.deviceId) as { n: number }).n;
  const before = heard();
  const second = openThread(office.db, `${them.deviceId}/office-site`, [`${me.deviceId}/home-central`], "Apa kabar");
  await postMessage(office.ctx, office.db, second.id, managerSender(them, peacock), "Apa kabar? Salam dari Bagas.");
  for (let i = 0; i < 3; i++) await round();
  expect(turns).toHaveLength(1);
  expect(reviewList(home.db)).toEqual([expect.objectContaining({ held: "first" })]);
  await pollOnce(office.ctx, office.db);
  expect(heard()).toBe(before);
});
