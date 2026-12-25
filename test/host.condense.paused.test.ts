import { describe, expect, test } from "bun:test";
import { Condenser } from "../src/host/host.condenser.ts";
import { noConnectionError } from "../src/host/manager.connection.ts";
import type { ManagerRegistry } from "../src/host/manager.registry.ts";

// A refused message while no connection is usable (a pause, or every quota used up): it waits, it does not fail.

/** `asleep`: the chat has no child and is woken first. Else it runs, is too long still, and would go on in a new chat. */
function world(asleep: boolean, why = noConnectionError(null, true)) {
  const state = { usable: false, sent: 0, moved: 0, failed: 0, gaveUp: false };
  const rec = { id: "m1", pid: asleep ? null : (1 as number | null) };
  const need = () => {
    if (!state.usable) throw why;
  };
  const reg = {
    useCondenser: () => undefined,
    refusalRoute: () => null,
    keepsRefused: () => state.sent + state.moved === 0,
    repairOf: () => ({ at: 0, failed: state.failed, turns: [], gaveUp: state.gaveUp, ...(asleep ? { away: "wait" as const } : { condensed: "spent" as const }) }),
    noteRepair: (_id: string, o: { failed?: number; gaveUp?: boolean }) => Object.assign(state, o),
    list: () => [rec],
    resume: async () => {
      need();
      rec.pid = 1;
    },
    resendRefused: async () => ++state.sent,
    condensedToday: () => 8,
    condenseTokens: () => 150_000,
    showRefused: () => undefined,
    noteTurn: () => undefined,
    condenseDesk: () => (asleep ? null : { next: async () => (need(), state.moved++, { id: "m2" }) }),
  };
  const log: string[] = [];
  return { state, log, condenser: new Condenser({ reg: reg as unknown as ManagerRegistry, paused: () => false, log: (l) => log.push(l) }) };
}

const settle = () => new Promise((r) => setTimeout(r, 5));

async function fiveRounds(w: ReturnType<typeof world>) {
  for (let i = 0; i < 5; i++) {
    w.condenser.tooLong("m1");
    await settle();
  }
  expect(w.state).toMatchObject({ failed: 0, gaveUp: false, sent: 0, moved: 0 });
  w.state.usable = true;
  w.condenser.tooLong("m1");
  await settle();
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
});
