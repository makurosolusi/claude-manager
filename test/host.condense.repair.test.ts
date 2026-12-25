import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { uploadsDir } from "../src/host/chat.attachments.ts";
import { childPaths } from "../src/host/chat.stdio.ts";
import { GO_ON } from "../src/host/host.condense.ts";
import { CONDENSE_DAY_MAX } from "../src/host/host.condenser.ts";
import type { HandoffFile } from "../src/host/host.handoff.types.ts";
import { wasDelivered } from "../src/policy/policy.orders.delivered.ts";
import { applyEvents, emptyChat } from "../src/web/lib/managers.model.ts";
import { chat as chatIn, dbs, ENDLESS_BIG, ENDLESS_WINDOW, restart as restartIn, verbs, type Chat, type Opts } from "./host.condense.fixture.ts";
import { MIN, regs } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

// Condensing and the repair of a chat that got too long never lose, cut, double or endlessly repeat a message, and never interrupt work.

const { test: unix } = posixOnly("a chat child that outlives its host");
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
  for (const db of dbs.splice(0)) db.close();
});
const home = useTempHome();
const chat = (o: Omit<Opts, "home"> = {}) => chatIn({ home: home.home, ...o });
const restart = (old: Chat, o: Omit<Opts, "home"> = {}) => restartIn(old, { home: home.home, ...o });

const send = (s: Chat, text: string, images: string[] = []) => s.reg.send(s.id, text, crypto.randomUUID(), "owner", images, "owner", { ownerTry: true });
const good = (s: Chat) => s.until(() => (s.rec().lastTurnOk && s.reg.quietChild(s.id) ? true : undefined), "a good turn");
const count = (s: Chat, text: string) => s.lines().filter((l) => l === text).length;
const LONG_ONE = `LONG ${"word ".repeat(4000)}THE END`;
const begun = (s: Chat) => s.until(() => { const st = s.children[0]!.mapState; return st.quiet?.on && st.turn === st.quiet.uuid ? true : undefined; }, "the condensing to begin");
/** Counts the interrupts the host sends to the chat's child; none reaches it. */
const interrupts = (s: Chat) => {
  let n = 0;
  s.children.at(-1)!.interrupt = async () => (n++, "ack");
  return () => n;
};
/** `n` times: the chat comes to rest and the time for the next try comes. */
const rounds = async (s: Chat, n: number) => {
  for (let i = 0; i < n; i++) {
    await s.rest();
    await Bun.sleep(30);
    await s.later(20);
  }
};
/** Tries until the host gives the message up. */
const toTheEnd = async (s: Chat) => {
  for (let i = 0; i < 6 && !s.log.some((l) => l.includes("goes with the next one")); i++) await rounds(s, 1);
  await s.logged("goes with the next one");
  await s.rest();
};

describe("a refused message is never forgotten, cut or doubled", () => {
  test("a good turn that ran behind it does not make the host forget it", async () => {
    const s = await chat();
    await send(s, "LONG a");
    await send(s, "HOLD b");
    await s.until(() => (s.evs().some((e) => e.type === "user" && e.text === "HOLD b") ? true : undefined), "his second message");
    s.open();
    await s.until(() => (count(s, "LONG a") === 2 ? true : undefined), "the refused one again");
    await good(s);
    expect(s.lines()).toEqual(["LONG a", "HOLD b", "/compact", "LONG a"]);
  }, 15_000);

  test("nor does a good automatic turn while it waits for a later try", async () => {
    const s = await chat({ compact: "fail,ok" });
    await send(s, "LONG please");
    await s.until(() => (s.rec().lastError?.message.includes("is kept") ? true : undefined), "the kept message");
    await s.reg.send(s.id, "a helper is done", "u-auto");
    await s.turnEnd("u-auto");
    for (let i = 0; i < 3 && s.compacts() < 2; i++) await rounds(s, 1);
    await s.until(() => (count(s, "LONG please") === 4 ? true : undefined), "the refused one again");
    await good(s);
    expect([s.compacts(), s.reg.keepsRefused(s.id)]).toEqual([2, false]);
  }, 15_000);

  test("a long one keeps every character when he writes meanwhile, and goes first, both as his own words", async () => {
    const s = await chat({ compact: "hold" });
    await send(s, LONG_ONE);
    await s.until(() => (s.compacts() ? true : undefined), "the condensing");
    await send(s, "and more");
    s.open();
    await s.until(() => (count(s, "and more") ? true : undefined), "his second message");
    await good(s);
    expect(s.lines()).toEqual([LONG_ONE, "/compact", LONG_ONE, "and more"]);
    expect(wasDelivered(s.id, "and more")).toBe(false);
  }, 15_000);

  test("a long one with a picture goes on whole in the new chat he starts", async () => {
    const s = await chat({ compact: "fail" });
    const picture = "00000000-0000-4000-8000-0000000000aa";
    mkdirSync(uploadsDir(), { recursive: true });
    writeFileSync(join(uploadsDir(), picture), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")); // test-only
    await send(s, LONG_ONE, [picture]);
    await toTheEnd(s);
    const { id: next } = await s.goOn(s.id);
    const again = await s.until(() => s.events.flatMap((e) => (e.type === "ev" && e.managerId === next && (e.ev as { type: string }).type === "user" ? [e.ev as { text: string; images?: unknown[] }] : []))[1], "his message there");
    expect([again.text.length, again.text.endsWith(LONG_ONE)]).toEqual([LONG_ONE.length, true]);
    expect(again.images).toHaveLength(1);
    await s.until(() => (s.rec().pid === null ? true : undefined), "the old chat asleep");
    expect(s.rec().exit?.reason).toBe("reaped");
    const there = s.events.filter((e) => e.type === "ev" && e.managerId === next && (e.ev as { text?: string }).text?.endsWith(LONG_ONE));
    expect(there).toHaveLength(1);
  }, 15_000);

  test("one the host gave up on goes whole with his next message, once", async () => {
    const s = await chat({ compact: "hold" });
    await send(s, LONG_ONE);
    await s.until(() => (s.compacts() ? true : undefined), "the condensing");
    await s.reg.stop(s.id);
    await s.tick();
    await s.until(() => (s.rec().unread ? true : undefined), "the word that it was not sent");
    s.env.FAKE_CONDENSED = "1";
    await send(s, "next one");
    await s.until(() => (count(s, "next one") ? true : undefined), "his next message");
    await good(s);
    expect(s.lines()).toEqual([LONG_ONE, "/compact", LONG_ONE, "next one"]);
    expect([s.rec().note, s.rec().unread]).toEqual([undefined, undefined]);
  }, 15_000);

  test("two were refused, and the API fails on the first one when they go again: it waits for a later try", async () => {
    const s = await chat();
    await send(s, "LONG FLAKY a");
    await send(s, "LONG b");
    await s.until(() => (count(s, "LONG b") === 2 ? true : undefined), "both again");
    await good(s);
    expect(s.reg.keepsRefused(s.id)).toBe(true);
    await s.later(20);
    await s.until(() => (count(s, "LONG FLAKY a") === 3 ? true : undefined), "the first one once more");
    await good(s);
    expect([s.compacts(), count(s, "LONG b"), s.reg.keepsRefused(s.id)]).toEqual([1, 2, false]);
  }, 15_000);

  test("a message he takes back while it waits behind the condensing stays taken back", async () => {
    const s = await chat({ compact: "hold" });
    await s.say("BIG");
    await s.later(20);
    await begun(s);
    await s.reg.send(s.id, "take this back", "u-back", "owner", [], "owner", { ownerTry: true });
    await s.until(() => (count(s, "take this back") ? true : undefined), "its arrival");
    expect(await s.reg.takeBack(s.id, "u-back")).toBe(true);
    await s.reg.stop(s.id);
    expect([s.rec().unread, s.reg.keepsRefused(s.id)]).toEqual([undefined, false]);
  }, 15_000);

  test("a chat put to sleep while its message waits comes back for it by itself", async () => {
    const s = await chat({ compact: "fail", workspace: true });
    await send(s, "LONG please");
    await s.logged("condensing failed");
    await s.rest();
    await Bun.sleep(30);
    s.clock.t += 15 * MIN;
    expect(await s.reg.reapTick()).toEqual([s.id]);
    expect(s.rec().unread).toBeUndefined();
    s.env.FAKE_COMPACT = "ok";
    for (let i = 0; i < 6 && s.compacts() < 2; i++) {
      await s.later(20); // the chat sleeps again after a try: nothing to wait for but the send itself
      await Bun.sleep(150);
    }
    await s.until(() => (count(s, "LONG please") === 4 ? true : undefined), "the refused one again");
    await good(s);
  }, 15_000);

  test("it shows once on the page after a repair, with its answer", async () => {
    const s = await chat();
    await send(s, "LONG please");
    await good(s);
    const page = applyEvents(emptyChat(), s.evs()).messages;
    expect(page.filter((m) => m.role === "user").map((m) => m.text)).toEqual(["LONG please"]);
    expect(page.at(-1)).toMatchObject({ role: "assistant", text: "done" });
  }, 15_000);
});

describe("the repair ends", () => {
  test("a message that never fits: a bounded number of tries, no paid condensing after that, and no new chat", async () => {
    const s = await chat({ window: ENDLESS_WINDOW });
    await send(s, ENDLESS_BIG);
    await rounds(s, 8);
    expect([s.compacts(), count(s, ENDLESS_BIG), s.reg.list().length]).toEqual([1, 4, 1]);
    expect(s.rec()).toMatchObject({ unread: { his: 1, said: ENDLESS_BIG.slice(0, 120) }, lastError: { next: "owner" } });
  }, 20_000);

  test("one that fits nowhere, moved on by him, ends there too and makes no third chat", async () => {
    const s = await chat({ window: ENDLESS_WINDOW });
    await send(s, ENDLESS_BIG);
    await toTheEnd(s);
    const { id } = await s.goOn(s.id);
    const next = verbs(s, id);
    await rounds(next, 8);
    expect(s.reg.list()).toHaveLength(2);
    expect(next.rec().unread).toMatchObject({ his: 1 });
  }, 30_000);

  test("a chat is condensed at most so many times a day", async () => {
    const s = await chat();
    for (let i = 0; i < CONDENSE_DAY_MAX + 2; i++) {
      await s.say("BIG");
      await s.later(20);
      await s.rest();
    }
    expect(s.compacts()).toBe(CONDENSE_DAY_MAX);
    s.clock.t += 24 * 60 * MIN;
    await s.say("BIG");
    await s.later(20);
    expect(s.compacts()).toBe(CONDENSE_DAY_MAX + 1);
  }, 30_000);
});

describe("work is never interrupted", () => {
  test("/compact is not written while a message of his waits in Claude Code, also between two turns", async () => {
    const s = await chat();
    await send(s, "LONG a");
    await send(s, "SLOW HOLD b");
    await s.until(() => (s.rec().lastError ? true : undefined), "the refusal");
    await s.tick();
    await Bun.sleep(150);
    expect(s.compacts()).toBe(0);
    s.open();
    await s.until(() => (count(s, "LONG a") === 2 ? true : undefined), "the refused one again");
    await good(s);
    expect(s.lines()).toEqual(["LONG a", "SLOW HOLD b", "/compact", "LONG a"]);
  }, 15_000);

  test("a condensing that takes too long is interrupted once, counted from its real start", async () => {
    const s = await chat({ compact: "hold" });
    const n = interrupts(s);
    await s.say("BIG");
    await s.later(20);
    await begun(s);
    await s.later(9);
    expect(n()).toBe(0);
    await s.later(1);
    await s.later(1);
    expect(n()).toBe(1);
    s.open();
    await s.rest();
    await s.reg.send(s.id, "hello", "u-after", "owner");
    await s.later(15);
    expect(n()).toBe(1);
  }, 15_000);

  test("it is never interrupted while his message waits behind it", async () => {
    const s = await chat({ compact: "hold" });
    const n = interrupts(s);
    await s.say("BIG");
    await s.later(20);
    await begun(s);
    await send(s, "and this");
    await s.later(12);
    expect(n()).toBe(0);
    s.open();
    await s.until(() => (count(s, "and this") ? true : undefined), "his message");
  }, 15_000);

  test("a condensing whose end never comes does not leave the chat busy for ever", async () => {
    const s = await chat({ compact: "hold" });
    interrupts(s);
    await s.say("BIG");
    await s.later(20);
    await begun(s);
    expect(s.reg.quietChild(s.id)).toBe(false);
    await s.later(31);
    expect([s.reg.quietChild(s.id), s.children[0]!.mapState.quiet?.on]).toEqual([true, false]);
    await s.logged("condensing failed");
  }, 15_000);
});

describe("Telegram", () => {
  test.each(["LONG please", "WORKED on it"])("%s: it hears nothing of the repair and gets the answer", async (text) => {
    const s = await chat();
    s.relay.track(s.id, "u-phone", text);
    await s.reg.send(s.id, text, "u-phone", "app", [], "owner", { ownerTry: true });
    await s.until(() => (s.phone.length ? true : undefined), "the answer");
    expect(s.phone).toEqual(["done"]);
    expect(s.relay.size()).toBe(0);
  }, 15_000);

  test("it hears of the failure once, when the host gave up, and is asked nothing", async () => {
    const s = await chat({ compact: "fail" });
    s.relay.track(s.id, "u-phone", "LONG please");
    await s.reg.send(s.id, "LONG please", "u-phone", "owner", [], "owner", { ownerTry: true });
    await toTheEnd(s);
    expect(s.phone).toHaveLength(1);
    expect(s.phone[0]).toContain("tersimpan");
    expect(s.phone[0]).not.toMatch(/kirim ulang|Buka|dashboard/i);
    await s.later(20);
    expect(s.phone).toHaveLength(1);
  }, 20_000);
});

describe("a host restart in the middle", () => {
  unix("of a condensing: it stays nobody's, his stop stays, and it is not made twice", async () => {
    const old = await chat({ compact: "hold" });
    await old.reg.send(old.id, "BIG HOLD", "u-stop", "owner");
    await old.until(() => (old.evs().some((e) => e.type === "lifecycle") ? true : undefined), "the turn");
    old.children[0]!.interrupt = async () => (old.open(), "ack");
    await old.reg.interrupt(old.id, { by: "owner" });
    await old.turnEnd("u-stop");
    await old.rest();
    rmSync(`${old.file}.gate`);
    await old.later(20);
    await begun(old);
    const active = old.rec().lastEventAt;
    const s = await restart(old);
    expect(s.rec().status).toBe("waiting");
    s.open();
    await s.rest();
    expect([s.rec().ownerStopHeld, s.rec().lastEventAt]).toEqual([true, active]);
    expect(s.events.some((e) => e.type === "ev" && (e.ev as { type: string }).type === "user")).toBe(false);
    await s.later(20);
    expect(s.compacts()).toBe(1);
  }, 20_000);

  unix("of a repair: the message goes on by itself, whole, after that one condensing, and Telegram gets its answer", async () => {
    const old = await chat({ compact: "hold" });
    await old.reg.send(old.id, LONG_ONE, "u-phone", "owner", [], "owner", { ownerTry: true });
    await begun(old);
    const s = await restart(old);
    s.relay.track(s.id, "u-phone", LONG_ONE, { key: "u-phone", since: s.clock.t, asked: true });
    s.open();
    await s.until(() => (count(s, LONG_ONE) === 2 ? true : undefined), "the refused one again");
    await good(s);
    expect(s.lines()).toEqual([LONG_ONE, "/compact", LONG_ONE]);
    expect(s.phone).toEqual(["done"]);
    expect(s.rec().unread).toBeUndefined();
  }, 20_000);

  unix("and the child dies then: no \"/compact\" as a message of his, and what he wrote behind it stays whole", async () => {
    const old = await chat({ compact: "hold" });
    await old.say("BIG");
    await old.later(20);
    await begun(old);
    const behind = `${"word ".repeat(4000)}THE END`;
    await send(old, behind);
    const s = await restart(old);
    process.kill(s.rec().pid!, "SIGKILL");
    await s.until(() => (s.rec().pid === null ? true : undefined), "the exit");
    expect(s.rec().unread).toMatchObject({ his: 1 });
    expect(s.rec().note).not.toContain("/compact");
    s.open();
    await s.reg.sendNote(s.id, "u-note");
    await s.turnEnd("u-note");
    expect(s.lines().at(-1)).toBe(behind);
  }, 20_000);
});

/** His message is under way through `hosts` restarts, and refused once the gate opens. `between` sees what each host left. */
const heldThenRefused = async (hosts: number, between?: (file: string) => void) => {
  let s = await chat();
  const uuid = crypto.randomUUID();
  await s.reg.send(s.id, "HOLD LONG please", uuid, "owner");
  await s.until(() => (s.children[0]!.mapState.turn === uuid ? true : undefined), "the turn to begin");
  for (let i = 0; i < hosts; i++) {
    const old = s;
    const handoff = old.reg.handoffAll.bind(old.reg);
    old.reg.handoffAll = async () => { const done = await handoff(); between?.(childPaths(old.id).handoff); return done; };
    s = await restart(old);
  }
  s.open();
  await good(s);
  return s;
};

describe("a turn under way when the host restarted, then refused as too long", () => {
  for (const hosts of [1, 2]) unix(`is sent again, once and whole, after ${hosts} restart(s)`, async () => {
    const s = await heldThenRefused(hosts);
    expect(s.lines()).toEqual(["HOLD LONG please", "/compact", "HOLD LONG please"]);
    expect(s.reg.keepsRefused(s.id)).toBe(false);
  }, 30_000);

  unix("is not sent again when it had already worked", async () => {
    const s = await heldThenRefused(1, (file) => {
      const h = JSON.parse(readFileSync(file, "utf8")) as HandoffFile;
      expect(h.mapState.flight!.run).toMatchObject({ worked: false });
      h.mapState.flight!.run!.worked = true;
      writeFileSync(file, JSON.stringify(h));
    });
    expect(s.lines()).toEqual(["HOLD LONG please", "/compact", GO_ON]);
  }, 30_000);
});
