import { describe, expect, test } from "bun:test";
import { CliError } from "../src/cli.error.ts";
import { Condenser } from "../src/host/host.condenser.ts";
import { noConnectionMessage } from "../src/host/manager.connection.ts";
import type { ManagerRegistry } from "../src/host/manager.registry.ts";

// A refused message of a sleeping chat, while a pause leaves no connection to wake it on: it waits, it does not fail.

function sleeping() {
  const state = { usable: false, sent: 0, failed: 0, gaveUp: false };
  const rec = { id: "m1", pid: null as number | null };
  const reg = {
    useCondenser: () => undefined,
    refusalRoute: () => null,
    keepsRefused: () => state.sent === 0,
    repairOf: () => ({ at: 0, failed: state.failed, away: "wait" as const, turns: [], gaveUp: state.gaveUp }),
    noteRepair: (_id: string, o: { failed?: number; gaveUp?: boolean }) => Object.assign(state, o),
    list: () => [rec],
    resume: async () => {
      if (!state.usable) throw new CliError(noConnectionMessage(null, true), 1, "conflict");
      rec.pid = 1;
    },
    resendRefused: async () => ++state.sent,
    showRefused: () => undefined,
    noteTurn: () => undefined,
    condenseDesk: () => null,
  };
  const log: string[] = [];
  return { state, log, condenser: new Condenser({ reg: reg as unknown as ManagerRegistry, paused: () => false, log: (l) => log.push(l) }) };
}

const settle = () => new Promise((r) => setTimeout(r, 5));

describe("no usable connection while a refused message waits", () => {
  test("stays kept past three rounds and goes by itself once a connection is usable", async () => {
    const s = sleeping();
    for (let i = 0; i < 5; i++) {
      s.condenser.tooLong("m1");
      await settle();
    }
    expect(s.state).toMatchObject({ failed: 0, gaveUp: false, sent: 0 });
    s.state.usable = true;
    s.condenser.tooLong("m1");
    await settle();
    expect(s.state.sent).toBe(1);
  });
});
