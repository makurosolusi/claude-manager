import { afterEach, describe, expect, test } from "bun:test";
import { Condenser } from "../src/host/host.condenser.ts";
import { noConnectionError } from "../src/host/manager.connection.ts";
import type { ManagerRegistry } from "../src/host/manager.registry.ts";
import { KEPT_WAITS } from "../src/host/turn.error.classify.ts";
import { errorLine } from "../src/web/lib/managers.status.ts";
import { tokenEntry } from "./connection.port.fixture.ts";
import { chat as chatIn, dbs, restart as restartIn, type Chat, type Opts } from "./host.condense.fixture.ts";
import { regs } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

// A refused message while no connection is usable (a pause, or every quota used up): it waits, it does not fail.

const { test: unix } = posixOnly("a chat child that outlives its host");
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
  for (const db of dbs.splice(0)) db.close();
});
const home = useTempHome();

/** `asleep`: the chat has no child and is woken first. Else it runs, is too long still, and would go on in a new chat. */
function world(asleep: boolean, why = noConnectionError(null, true)) {
  const state = { usable: false, sent: 0, moved: 0, failed: 0, gaveUp: false, at: 0, told: [] as string[] };
  const rec = { id: "m1", pid: asleep ? null : (1 as number | null), lastError: undefined as { message: string } | undefined };
  const need = () => {
    if (!state.usable) throw why;
  };
  const reg = {
    useCondenser: () => undefined,
    connectionBack: () => {},
    connectionUsable: () => state.usable,
    connectionHeld: () => !state.usable,
    dropWaiting: () => {
      if (rec.lastError?.message === KEPT_WAITS) rec.lastError = undefined;
    },
    refusalRoute: () => null,
    keepsRefused: () => state.sent + state.moved === 0,
    repairOf: () => ({ at: state.at, failed: state.failed, turns: [], gaveUp: state.gaveUp, ...(asleep ? { away: "wait" as const } : { condensed: "spent" as const }) }),
    noteRepair: (_id: string, o: { failed?: number; gaveUp?: boolean; at?: number }) => Object.assign(state, o),
    list: () => [rec],
    resume: async () => {
      need();
      rec.pid = 1;
    },
    resendRefused: async () => ++state.sent,
    condensedToday: () => 8,
    condenseTokens: () => 150_000,
    showRefused: () => undefined,
    noteTurn: (_id: string, r: { ok: boolean; error?: { message: string } }) => {
      rec.lastError = r.error;
      if (r.error) state.told.push(r.error.message);
    },
    condenseDesk: () => (asleep ? null : { next: async () => (need(), state.moved++, { id: "m2" }) }),
  };
  const log: string[] = [];
  const start = () => new Condenser({ reg: reg as unknown as ManagerRegistry, paused: () => false, log: (l) => log.push(l) });
  return { state, rec, reg, log, start, condenser: start() };
}

const settle = () => new Promise((r) => setTimeout(r, 5));

async function fiveRounds(w: ReturnType<typeof world>) {
  for (let i = 0; i < 5; i++) {
    w.condenser.tooLong("m1");
    await settle();
  }
  expect(w.state).toMatchObject({ failed: 0, gaveUp: false, sent: 0, moved: 0, at: 0, told: [KEPT_WAITS] });
  w.state.usable = true;
  w.reg.connectionBack();
  await settle();
  expect(w.rec.lastError).toBeUndefined();
}

describe("no usable connection while a refused message waits", () => {
  for (const [name, why] of [["paused", noConnectionError(null, true)], ["exhausted until a reset", noConnectionError("2026-12-25T10:00:00.000Z")], ["all rejected", noConnectionError(null)]] as const) {
    test(`${name}: a sleeping chat keeps it past three rounds and it goes by itself once a connection is usable`, async () => {
      const w = world(true, why);
      await fiveRounds(w);
      expect(w.state.sent).toBe(1);
    });
  }

  test("a new chat that can't be started is no failed round either", async () => {
    const w = world(false);
    await fiveRounds(w);
    expect(w.state.moved).toBe(1);
  });

  test("a round spaced out for another reason keeps its time when a connection returns", async () => {
    const w = world(true);
    Object.assign(w.state, { usable: true, at: Date.now() + 60_000, failed: 1 });
    w.reg.connectionBack();
    await w.condenser.tick().catch(() => undefined);
    await settle();
    expect(w.state).toMatchObject({ sent: 0, failed: 1 });
  });

  test("two signals in a row send it once", async () => {
    for (const asleep of [true, false]) {
      const w = world(asleep);
      w.state.usable = true;
      w.reg.connectionBack();
      w.reg.connectionBack();
      await settle();
      expect(w.state.sent + w.state.moved).toBe(1);
    }
  });

  test("the last condensing before giving up waits for a connection too", async () => {
    const w = world(false); // a live child
    let condensed = 0;
    Object.assign(w.reg, { repairOf: () => ({ at: 0, failed: 2, turns: [], away: "gone" as const }), condensedToday: () => 0, condense: async () => (condensed++, null) });
    w.condenser.tooLong("m1");
    await settle();
    expect([condensed, w.state.told]).toEqual([0, [KEPT_WAITS]]);
  });

  test("the page says why it waits", () => {
    expect(errorLine({ class: "context", message: KEPT_WAITS, at: "2026-12-25T10:00:00.000Z", next: "ignore", retry: null })).toEndWith(` · ${KEPT_WAITS}`);
  });
});

describe("a paused connection and a real chat", () => {
  const conns = () => [tokenEntry("a", "tok-aa")];
  const opts = (o: Omit<Opts, "home"> = {}): Opts => ({ home: home.home, conns: conns(), compact: "fail", ...o });
  const send = (s: Chat) => s.reg.send(s.id, "LONG please", crypto.randomUUID(), "owner", [], "owner", { ownerTry: true });
  /** A used-up quota: the live child still answers. */
  const mark = (s: Chat) => s.port.health_.set("a", { fp: "fp-aa", status: "exhausted", until: new Date(s.clock.t + 24 * 3_600_000).toISOString() });
  const kept = async (o: Omit<Opts, "home"> = {}) => {
    const s = await chatIn(opts(o));
    s.port.entries[0]!.paused = true;
    await send(s);
    await s.until(() => (s.rec().lastError?.message === KEPT_WAITS ? true : undefined), "the wait");
    return s;
  };
  const newChat = (s: Chat) => s.until(() => (s.rec().continuedIn && !s.rec().lastError ? true : undefined), "the new chat");
  const sent = (s: Chat) => s.lines().filter((l) => l.endsWith("LONG please")).length;

  test("nothing is paid for while it waits, and it goes at once when the connection is back", async () => {
    const s = await kept();
    await s.later(1);
    expect([s.compacts(), s.reg.list().length, s.reg.keepsRefused(s.id)]).toEqual([0, 1, true]);
    delete s.port.entries[0]!.paused;
    s.reg.pumpLine();
    s.reg.pumpLine();
    await newChat(s);
    expect([s.compacts(), s.reg.list().length]).toEqual([1, 2]);
    await s.until(() => (sent(s) === 2 ? true : undefined), "the message again");
  }, 15_000);

  test("a live chat whose connection is only marked is condensed and sends again as before", async () => {
    const s = await chatIn(opts({ compact: "ok" }));
    mark(s);
    await send(s);
    await s.until(() => (sent(s) === 2 ? true : undefined), "the message again");
    expect([s.compacts(), s.reg.list().length]).toEqual([1, 1]);
  }, 15_000);

  test("marked and condensing fails: the new chat waits for the reset, without condensing again", async () => {
    const s = await chatIn(opts());
    mark(s);
    await send(s);
    await s.until(() => (s.rec().lastError?.message === KEPT_WAITS ? true : undefined), "the wait");
    await s.later(1);
    await s.later(1);
    expect([s.compacts(), s.reg.list().length, s.reg.keptWaiting()]).toEqual([1, 1, true]);
    s.port.health_.delete("a");
    s.reg.pumpLine();
    await newChat(s);
    expect(s.compacts()).toBe(1);
  }, 15_000);

  test("a real error that came during the wait stays, and the end of the wait does not call a turn good", async () => {
    const s = await kept();
    s.reg.noteTurn(s.id, { ok: false, error: { class: "auth", message: "Sign-in failed", at: new Date(s.clock.t).toISOString(), next: "owner", retry: null } });
    await s.later(1);
    expect(s.rec().lastError?.message).toBe("Sign-in failed");
    delete s.port.entries[0]!.paused;
    s.reg.pumpLine();
    await s.until(() => (s.rec().continuedIn ? true : undefined), "the new chat");
    await Bun.sleep(50);
    expect([s.rec().lastError?.message, s.rec().lastTurnOk]).toEqual(["Sign-in failed", false]);
  }, 15_000);

  test("the end of the wait takes its own line off without calling a turn good", async () => {
    const s = await kept();
    delete s.port.entries[0]!.paused;
    s.reg.pumpLine();
    await newChat(s);
    expect(s.rec().lastTurnOk).toBe(false);
  }, 15_000);

  test("his Stop while it waits ends the wait: kept for his next message, no new chat", async () => {
    const s = await kept();
    await s.reg.stop(s.id);
    await s.later(1);
    await s.until(() => (s.rec().lastError?.message.includes("goes with your next one") ? true : undefined), "the end");
    delete s.port.entries[0]!.paused;
    s.reg.pumpLine();
    await s.later(1);
    expect([s.reg.list().length, sent(s), s.reg.keepsRefused(s.id)]).toEqual([1, 1, true]);
  }, 15_000);

  test("once the spending limit holds it, the chat no longer blames the connection", async () => {
    let over = false;
    const s = await kept({ paused: () => over });
    over = true;
    await s.later(1);
    expect([s.rec().lastError, s.reg.keepsRefused(s.id)]).toEqual([undefined, true]);
  }, 15_000);

  test("a hand-over to a new chat while it waits leaves no line on the old one", async () => {
    const s = await kept();
    delete s.port.entries[0]!.paused;
    await s.reg.condenseDesk()!.next(s.id);
    await s.later(1);
    expect([s.rec().continuedIn !== undefined, s.rec().lastError]).toEqual([true, undefined]);
  }, 15_000);

  unix("a host restart while it waits: it still says so, and goes at the first look after the return", async () => {
    const old = await kept();
    const s = await restartIn(old, opts({ conns: [{ ...conns()[0]!, paused: true }] }));
    await s.later(1);
    expect([s.rec().lastError?.message, s.reg.keepsRefused(s.id), s.reg.list().length]).toEqual([KEPT_WAITS, true, 1]);
    delete s.port.entries[0]!.paused;
    await s.later(1);
    await newChat(s);
    await s.until(() => (sent(s) === 2 ? true : undefined), "the message again");
  }, 20_000);
});
