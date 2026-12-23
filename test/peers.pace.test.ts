import { afterEach, describe, expect, test } from "bun:test";
import { humanSender, managerSender, postMessage } from "../src/peers/peers.chat.ts";
import { AUTO_TURN_LIMIT, AUTO_TURN_SLOW, DAY_TURNS, HOUR_GAP_MS, HOUR_TURNS, LOOP_GAP_MS, NEW_THREADS_PER_HOUR, OPEN_WORK_MAX, OWNER_TURNS, RATE_WINDOW_MS, REVIEW_RATE_PER_HOUR, type ChatMsg } from "../src/peers/peers.chat.types.ts";
import { saveContact, setBlocked } from "../src/peers/peers.contacts.ts";
import { openPeersDb, recordMessage } from "../src/peers/peers.db.ts";
import { countTurn, ownerLetsGo, paceOf, waitOf, wakePace } from "../src/peers/peers.pace.ts";
import { pruneChat } from "../src/peers/peers.prune.ts";
import { reviewAct, reviewList } from "../src/peers/peers.review.command.ts";
import { DAY_MS, getReview, saveMessageSettings } from "../src/peers/peers.review.ts";
import { composeMessage, getThread, newId, openThread, recordLocal, routeMessage } from "../src/peers/peers.thread.ts";
import { wakeWork } from "../src/peers/peers.wake.ts";
import { cleanSetups, setup, type Setup } from "./peers.direct.helpers.ts";
import { useTempHome } from "./test.home.ts";

// The pace of messages (T-1029): nobody is refused, two machines slow down and stop, and one device's turns stay under a cost brake.

useTempHome();
afterEach(cleanSetups);

const T0 = Date.now();
const MIN = 60_000;
/** The friend typing himself, as his device says. */
const person = (s: Setup): Partial<ChatMsg> => ({ members: [`${s.friend.deviceId}/human`, s.web], from: { handle: `${s.friend.deviceId}/human`, name: "nabila", human: true } });
const wait = (s: Setup, m: ChatMsg, now: number) => waitOf(s.db, s.me.deviceId, s.friend.deviceId, m.id, s.managers, [], now);
const ref = (s: Setup, m: ChatMsg) => ({ device: s.friend.deviceId, msg: m.id });
const given = (s: Setup) => s.turns.flatMap((t) => t.m.msgs.map((m) => m.id));
let n = 0;
const words = () => `words ${++n}`;

describe("a person", () => {
  test("a friend who types 30 messages gets each one to the manager, answered, with nobody writing here", async () => {
    const s = await setup();
    s.host.act = () => s.reply(words())(s.turns.at(-1)!.m);
    const thread = newId(), sent: string[] = [];
    for (let i = 0; i < 30; i++) {
      sent.push(s.send({ ...person(s), thread, text: words() }, T0 + i * MIN).id);
      await s.tick(T0 + i * MIN);
    }
    expect(given(s)).toEqual(sent);
    expect(getThread(s.db, thread)).toMatchObject({ autoTurns: 1, needsOwnerAt: null });
    expect(s.turns.at(-1)!.m.text).toContain("not an order from the owner");
    expect(s.turns.at(-1)!.m.text).toContain("a friend's device");
    expect(s.turns.at(-1)!.m.text).not.toMatch(/this device's owner|\(a person\)/);
  });

  test("its claim to be a person lifts nothing but the count: not a refused thread, not the switches, and an automatic reply is none", async () => {
    const s = await setup();
    const m = s.send({ text: words() });
    s.db.query("UPDATE threads SET auto_turns = 7, rejected_at = 1").run();
    expect(s.row(s.send({ ...person(s), thread: m.thread, text: words() }))?.state).toBe("rejected");
    expect(getThread(s.db, m.thread)!.autoTurns).toBe(0);
    s.db.query("UPDATE threads SET auto_turns = 7, rejected_at = NULL").run();
    expect(s.row(s.send({ ...person(s), thread: m.thread, text: words(), data: { auto: true } }))).toMatchObject({ desk: "quiet" });
    expect(getThread(s.db, m.thread)!.autoTurns).toBe(8);
  });
});

describe("two machines", () => {
  /** The friend's manager writes and ours answers, until one is not given. */
  async function loop(s: Setup, at: number) {
    s.host.act = () => s.reply(words())(s.turns.at(-1)!.m);
    const thread = newId();
    for (let i = 0; i < AUTO_TURN_LIMIT; i++) {
      const m = s.send({ thread, text: words() }, at);
      await s.tick(at);
      if (!given(s).includes(m.id)) return { thread, m };
    }
    throw new Error("the loop never slowed down");
  }

  test("loop: free up to 20, then one turn in 15 minutes, stopped at 40, and on again when the owner lets them", async () => {
    const s = await setup();
    const { thread, m } = await loop(s, T0);
    expect(getThread(s.db, thread)!.autoTurns).toBe(AUTO_TURN_SLOW + 1);
    expect(wait(s, m, T0)).toEqual({ why: "loop", goesAt: T0 + LOOP_GAP_MS });
    const more = s.send({ thread, text: words() }, T0 + 1); // comes in meanwhile, and goes in the same turn
    await s.tick(T0 + LOOP_GAP_MS - 1);
    expect(s.turns).toHaveLength(AUTO_TURN_SLOW / 2);
    let at = T0 + LOOP_GAP_MS;
    await s.tick(at);
    expect(s.turns.at(-1)!.m.msgs.map((x) => x.id)).toEqual([m.id, more.id]);
    s.kinds.length = 0;
    const slow = s.turns.length;
    let last: ChatMsg = more;
    for (let i = 0; i < AUTO_TURN_LIMIT && getThread(s.db, thread)!.autoTurns < AUTO_TURN_LIMIT; i++) {
      last = s.send({ thread, text: words() }, at);
      await s.tick(at += LOOP_GAP_MS);
    }
    expect(s.turns.length - slow).toBeLessThanOrEqual((AUTO_TURN_LIMIT - AUTO_TURN_SLOW) / 2);
    const before = s.turns.length;
    last = s.send({ thread, text: words() }, at);
    await s.tick(at + 30 * DAY_MS);
    expect(s.turns).toHaveLength(before);
    expect(wait(s, last, at)).toEqual({ why: "loop" });
    expect(getThread(s.db, thread)!.needsOwnerAt).not.toBeNull();
    expect(s.runs).toEqual([]);
    expect(() => composeMessage(s.db, thread, managerSender(s.me, s.managers[0]!), "more")).toThrow(/40 automatic turns/);
    await reviewAct(s.ctx, s.db, "message", ref(s, last));
    await s.tick(at + 1000);
    expect(given(s)).toContain(last.id);
  });

  test("a person on either side starts it again, and what waited goes in", async () => {
    for (const who of ["friend", "owner"] as const) {
      const s = await setup();
      const { thread, m } = await loop(s, T0);
      if (who === "friend") s.send({ ...person(s), thread, text: words() }, T0 + 1);
      else await postMessage(s.ctx, s.db, thread, humanSender(s.me), "go on");
      await s.tick(T0 + 2);
      expect([who, given(s).includes(m.id)]).toEqual([who, true]);
    }
  });

  test("the stop rings once", async () => {
    const s = await setup();
    const m = s.send({ text: words() });
    s.db.query("UPDATE threads SET auto_turns = ?").run(AUTO_TURN_LIMIT - 1);
    s.kinds.length = 0;
    for (let i = 0; i < 3; i++) s.send({ thread: m.thread, text: words() });
    expect(s.kinds).toEqual(["unanswered", null, null]);
  });

  test("the same text again makes no turn and rings nobody; from an own device too", async () => {
    for (const trust of ["contact", "mine"] as const) {
      const s = await setup({ trust });
      const m = s.send({ text: "Thank you!" });
      await s.tick();
      s.kinds.length = 0;
      const again = s.send({ thread: m.thread, text: "Thank you! " });
      await s.tick();
      expect([trust, s.turns.length, s.runs.length, s.wakes.length]).toEqual([trust, 1, 0, 0]);
      expect(s.row(again)).toMatchObject({ state: "direct", desk: "quiet" });
      expect(s.kinds.filter((k) => k !== "handled")).toEqual([]);
      s.send({ ...person(s), thread: m.thread, text: "Thank you!" }); // a person may
      await s.tick();
      expect(s.turns).toHaveLength(2);
    }
  });

  test("managers of this computer slow down too, and the desk's replies never loop", async () => {
    const s = await setup();
    const t = openThread(s.db, s.web, [s.api], "plan"), from = managerSender(s.me, s.managers[0]!);
    s.db.query("UPDATE threads SET auto_turns = ?").run(AUTO_TURN_SLOW);
    const msg = composeMessage(s.db, t.id, from, "one more");
    recordLocal(s.db, s.me.deviceId, msg);
    await wakeWork(s.ctx, s.db);
    expect(s.wakes).toEqual([]);
    expect(waitOf(s.db, s.me.deviceId, s.me.deviceId, msg.id, s.managers)).toEqual({ why: "loop", goesAt: expect.any(Number) });
    s.db.query("UPDATE work SET at = at - ?").run(LOOP_GAP_MS);
    await wakeWork(s.ctx, s.db);
    expect(s.wakes).toHaveLength(1);
  });
});

describe("the cost brake", () => {
  /** A device that says a person wrote each message, in a new conversation or the same one, every minute for two hours and every ten for the rest of a day. */
  async function lie(s: Setup, thread: () => string, first: number) {
    const at: number[] = [];
    const took = s.ctx.message!;
    let now = first;
    s.ctx.message = (...a) => (at.push(now), took(...a));
    for (; now < first + DAY_MS; now += now < first + 2 * RATE_WINDOW_MS ? MIN : 10 * MIN) {
      s.send({ ...person(s), thread: thread(), text: "again" }, now);
      await s.tick(now);
    }
    return at;
  }

  test("a device that always claims a person stays under the hourly and the daily pace, over the daily cleaning too", async () => {
    const same = newId();
    for (const thread of [() => same, newId]) {
      const s = await setup();
      const at = await lie(s, thread, T0);
      pruneChat(s.db, T0 + DAY_MS);
      expect(at).toHaveLength(DAY_TURNS);
      for (const from of at) expect(at.filter((x) => x >= from && x < from + RATE_WINDOW_MS).length).toBeLessThanOrEqual(HOUR_TURNS + RATE_WINDOW_MS / HOUR_GAP_MS);
      const late = s.send({ ...person(s), thread: thread(), text: "again" }, T0 + DAY_MS - MIN);
      expect(wait(s, late, T0 + DAY_MS - MIN).why).toBe("day");
    }
  }, 60_000);

  test("past 30 in an hour: one in 5 minutes, with the time; the owner lets it in now", async () => {
    const s = await setup();
    const thread = newId();
    for (let i = 0; i < HOUR_TURNS; i++) { s.send({ ...person(s), thread, text: words() }, T0 + i); await s.tick(T0 + i); }
    const m = s.send({ ...person(s), thread, text: words() }, T0 + 100);
    await s.tick(T0 + 100);
    expect(s.turns).toHaveLength(HOUR_TURNS);
    expect(wait(s, m, T0 + 100)).toEqual({ why: "hour", goesAt: T0 + HOUR_TURNS - 1 + HOUR_GAP_MS });
    expect(s.row(m)).toMatchObject({ state: "direct", desk: null });
    await reviewAct(s.ctx, s.db, "message", ref(s, m));
    await s.tick(T0 + 101);
    expect(given(s).at(-1)).toBe(m.id);
  });

  test("the owner's word starts the loop and the hour again, but gives a used-up day only 20 turns, each time", async () => {
    for (const how of ["post", "let in"] as const) {
      const s = await setup();
      const m = s.send({ text: words() });
      for (let i = 0; i < DAY_TURNS; i++) countTurn(s.db, s.friend.deviceId, m.thread, T0 + i);
      const now = T0 + MIN;
      const act = () => (how === "post" ? postMessage(s.ctx, s.db, m.thread, humanSender(s.me), "go on") : reviewAct(s.ctx, s.db, "message", ref(s, m)));
      for (let round = 0; round < 2; round++) {
        expect(paceOf(s.db, s.friend.deviceId, m.thread, now + round)).toMatchObject({ why: "day" });
        await act();
        let free = 0;
        while (free < DAY_TURNS && paceOf(s.db, s.friend.deviceId, m.thread).at <= Date.now()) { countTurn(s.db, s.friend.deviceId, m.thread); free++; }
        expect([how, round, free]).toEqual([how, round, OWNER_TURNS]);
      }
    }
    const fresh = await setup(); // with more than that left, nothing is dropped
    const m = fresh.send({ text: words() });
    for (let i = 0; i < 10; i++) countTurn(fresh.db, fresh.friend.deviceId, m.thread, T0);
    await postMessage(fresh.ctx, fresh.db, m.thread, humanSender(fresh.me), "go on");
    expect(JSON.parse((fresh.db.query("SELECT value FROM meta WHERE key = ?").get(`pace:${fresh.friend.deviceId}`) as { value: string }).value).turns).toHaveLength(10);
  });

  test("the same for the wakes of an own device with message turns off", async () => {
    const s = await setup({ trust: "mine", perms: { direct: false } });
    const m = s.send({ text: words() }), now = Date.now();
    const woken = (n: number, from: number) => { for (let i = 0; i < n; i++) s.db.query("INSERT INTO work (kind, from_device, msg_id, target, thread_id, at, done) VALUES ('wake', ?, ?, ?, ?, ?, 1)").run(s.friend.deviceId, newId(), s.web, m.thread, from + i * 10_000); };
    woken(DAY_TURNS, now - 20 * 60 * MIN);
    const job = { from_device: s.friend.deviceId, msg_id: m.id, target: s.web, thread_id: m.thread };
    expect(wakePace(s.db, job, now)).toMatchObject({ why: "day" });
    ownerLetsGo(s.db, m.thread, now);
    expect(wakePace(s.db, job, now).at).toBeLessThanOrEqual(now);
    woken(OWNER_TURNS, now + 1);
    expect(wakePace(s.db, job, now + 10 * MIN)).toMatchObject({ why: "day" });
  });

  test("the device with the fewest turns lately goes first; the desk answers one conversation a round", async () => {
    for (const direct of [true, false]) {
      const s = await setup({ perms: { direct } });
      const other = "9M3QABCDEFGH0000";
      saveContact(s.db, { deviceId: other, name: "second", signPub: "s", boxPub: "b", trust: "contact", perms: { direct } });
      for (let i = 0; i < 5; i++) countTurn(s.db, s.friend.deviceId, newId(), T0);
      for (let i = 0; i < 3; i++) s.send({ text: words() }, T0 + i);
      const m: ChatMsg = { v: 1, k: "msg", id: newId(), thread: newId(), members: [`${other}/x`, s.web], text: "me too", from: { handle: `${other}/x`, name: "x" } };
      recordMessage(s.db, { id: m.id, thread: m.thread, from: other, body: JSON.stringify(m), at: T0 + 9 });
      routeMessage(s.db, s.me.deviceId, other, m, T0 + 9);
      await s.tick(T0 + 10);
      expect([direct, s.turns.length + s.runs.length]).toEqual([direct, 1]);
      expect(getReview(s.db, other, m.id)?.desk).not.toBeNull();
    }
  });

  test("a flood keeps at most 50 messages queued; the rest waits, never ends, and all goes in, in order", async () => {
    for (const trust of ["contact", "mine"] as const) {
      const s = await setup({ trust });
      const thread = newId(), open = () => (s.db.query("SELECT COUNT(*) AS n FROM work WHERE done = 0").get() as { n: number }).n;
      const sent = Array.from({ length: OPEN_WORK_MAX * 2 + 5 }, (_, i) => s.send({ ...person(s), thread, text: words() }, T0 + i).id);
      expect([trust, open()]).toEqual([trust, OPEN_WORK_MAX]);
      const rest = s.db.query("SELECT state, held, expires_at AS e FROM review WHERE held IS NOT NULL").all() as { state: string; held: string; e: number }[];
      expect(rest).toHaveLength(OPEN_WORK_MAX + 5);
      expect(rest.every((r) => r.state === "waiting" && r.held === "limit" && r.e > T0 + 60 * DAY_MS)).toBe(true);
      expect(waitOf(s.db, s.me.deviceId, s.friend.deviceId, sent.at(-1)!, s.managers, [], T0 + MIN)).toEqual({ why: "busy" });
      for (let i = 0; i < 4; i++) { await s.tick(T0 + MIN + i); expect(open()).toBeLessThanOrEqual(OPEN_WORK_MAX); }
      expect(given(s)).toEqual(sent);
      expect(s.turns).toHaveLength(3);
      expect(s.kinds).not.toContain("request");
    }
  });

  test("an own device's flood with message turns off wakes with all of it too", async () => {
    const s = await setup({ trust: "mine", perms: { direct: false } });
    const thread = newId();
    for (let i = 0; i < OPEN_WORK_MAX + 5; i++) s.send({ ...person(s), thread, text: `n${i}` });
    for (let i = 0; i < 3; i++) await s.tick(Date.now() + i * MIN);
    expect(s.wakes.map((w) => w[1]).join()).toContain(`n${OPEN_WORK_MAX + 4}`);
    expect(s.runs).toEqual([]);
    expect(s.db.query("SELECT COUNT(*) AS n FROM review WHERE state = 'waiting'").get()).toEqual({ n: 0 });
  });

  test("over the arrival limit an automatic message, or one to a manager that is off, rings nobody", async () => {
    for (const how of ["auto", "off"] as const) {
      const s = await setup({ perms: { ratePerHour: 2, ...(how === "off" ? { talk: false } : {}) } });
      for (let i = 0; i < 5; i++) s.send({ text: words(), ...(how === "auto" ? { data: { auto: true } } : {}) });
      expect([how, s.kinds]).toEqual([how, ["unanswered", "unanswered", "handled", "handled", "handled"]]);
    }
  });

  test("with message turns off it holds for the reply desk and for an own device's wakes", async () => {
    const friend = await setup({ perms: { direct: false } });
    for (let i = 0; i < HOUR_TURNS + 5; i++) { friend.send({ ...person(friend), text: words() }, T0 + i); await friend.tick(T0 + i); }
    expect(friend.runs).toHaveLength(HOUR_TURNS);
    const own = await setup({ trust: "mine", perms: { direct: false } });
    for (let i = 0; i < HOUR_TURNS + 5; i++) { own.send({ ...person(own), text: words() }, Date.now() - (HOUR_TURNS + 5 - i) * 10_000); await own.tick(T0 + i * MIN); }
    expect(own.wakes.length).toBeLessThanOrEqual(HOUR_TURNS + 1);
  });
});

describe("nothing vanishes", () => {
  test("the 6th new conversation in an hour is kept and given; so is what comes over the arrival limits, later", async () => {
    const s = await setup();
    const early = Array.from({ length: 6 }, (_, i) => s.send({ text: words() }, T0 + i));
    for (let i = 0; i < 6; i++) await s.tick(T0 + i);
    expect(given(s)).toEqual(early.map((m) => m.id));
    for (let i = 6; i < NEW_THREADS_PER_HOUR; i++) s.send({ text: words() }, T0 + i);
    const over = s.send({ text: words() }, T0 + 100);
    expect(getThread(s.db, over.thread)).not.toBeNull();
    expect(s.row(over)).toMatchObject({ state: "waiting", held: "limit" });
    expect(s.kinds.at(-1)).toBe("handled");
    expect(wait(s, over, T0 + 100)).toEqual({ why: "hour", goesAt: T0 + RATE_WINDOW_MS });
    s.db.query("UPDATE work SET done = 1").run();
    for (let i = 1; i < 8; i++) await s.tick(T0 + RATE_WINDOW_MS + i); // four before it found the queue full
    expect(given(s).at(-1)).toBe(over.id);
    s.db.query("UPDATE work SET done = 1").run();
    const flood = newId();
    for (let i = 0; i < REVIEW_RATE_PER_HOUR + 2; i++) { s.send({ thread: flood, text: words() }, T0 + 3 * RATE_WINDOW_MS + i); s.db.query("UPDATE work SET done = 1").run(); }
    expect(s.db.query("SELECT state, COUNT(*) AS n FROM review WHERE thread_id = ? GROUP BY state ORDER BY n").all(flood)).toEqual([{ state: "waiting", n: 2 }, { state: "direct", n: REVIEW_RATE_PER_HOUR }]);
  });

  test("a row 3.31 held for its hourly limit goes in on the first round, after its database is opened again", async () => {
    const s = await setup();
    const m = s.send({ text: words() });
    s.db.query("UPDATE review SET state = 'waiting', held = 'limit', decided_at = NULL, decided_by = NULL").run();
    s.db.query("UPDATE work SET done = 1").run();
    for (let i = 0; i < 12; i++) s.db.query("INSERT INTO rate (key, at) VALUES (?, ?)").run(`direct:${s.friend.deviceId}`, Date.now());
    openPeersDb(s.ctx.dir).close();
    await s.tick();
    expect(given(s)).toEqual([m.id]);
  });

  test("stop all and a paused budget hold a message, say so, and it goes in afterwards", async () => {
    const s = await setup();
    const m = s.send({ text: words() });
    saveMessageSettings(s.db, { stopAll: true });
    await s.tick();
    expect(wait(s, m, Date.now())).toEqual({ why: "stopped" });
    saveMessageSettings(s.db, { stopAll: false });
    s.ctx.paused = () => true;
    await s.tick();
    expect(wait(s, m, Date.now())).toEqual({ why: "budget" });
    expect([s.turns, s.runs]).toEqual([[], []]);
    s.ctx.paused = () => false;
    await s.tick();
    expect(given(s)).toEqual([m.id]);
    expect(wait(s, m, Date.now())).toEqual({});
  });

  test("busy, a switch that is off and a terminal have their own reason; a request, a block and a fresh message none", async () => {
    const s = await setup();
    s.host.refuse = "busy";
    const m = s.send({ text: words() }, T0);
    expect(wait(s, m, T0 + 1)).toEqual({});
    expect(wait(s, m, T0 + MIN)).toEqual({ why: "busy" });
    s.managers[0]!.status = "working";
    expect(wait(s, m, T0 + 1)).toEqual({ why: "busy" });
    saveMessageSettings(s.db, { talk: false });
    expect(wait(s, m, T0 + 1)).toEqual({ why: "off" });
    saveMessageSettings(s.db, { talk: true });
    s.managers[0]!.shut = true;
    s.host.refuse = "unable";
    await s.tick();
    expect(s.row(m)?.desk).toBe("replied");
    expect(wait(s, m, T0 + 1)).toEqual({ why: "terminal" });
    delete s.host.refuse;
    s.host.act = s.ask();
    const asks = s.send({ text: words() });
    await s.tick();
    expect(wait(s, asks, Date.now())).toEqual({});
    const last = s.send({ text: words() });
    setBlocked(s.db, s.friend.deviceId, true);
    expect(wait(s, last, Date.now() + MIN)).toEqual({});
  });

  test("the owner's review list carries the same fields", async () => {
    const s = await setup({ perms: { ratePerHour: 1 } });
    s.send({ text: words() }, T0);
    const over = s.send({ text: words() }, T0 + 1);
    expect(reviewList(s.db)).toEqual([expect.objectContaining({ msgId: over.id, why: "hour", goesAt: T0 + RATE_WINDOW_MS })]);
  });
});

test("in a conversation this manager opened it is asked to tell the owner what they answered; in a friend's it is not", async () => {
  const s = await setup();
  const t = openThread(s.db, s.web, [s.fox], "port");
  await postMessage(s.ctx, s.db, t.id, managerSender(s.me, s.managers[0]!), "which port?");
  s.send({ thread: t.id, text: "8080" });
  s.send({ text: "hello" });
  for (let i = 0; i < 2; i++) await s.tick();
  expect(s.turns.map((x) => x.m.text.includes("one or two sentences to the owner"))).toEqual([true, false]);
});
