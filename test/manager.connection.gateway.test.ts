import { describe, expect, test } from "bun:test";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { memPort, tokenEntry } from "./connection.port.fixture.ts";

// A routed chat stamps the gateway URL it was spawned with; a new host process has another port, so that chat is stale.

const GW = (port: number) => `http://127.0.0.1:${port}`; // test-only
const openai = tokenEntry("a", "sk-list-token-AA", { api: "openai" });
const rec = (gw?: string): ManagerRecord => ({
  id: "m0", cwd: "/p", projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: true, status: "waiting", transcriptPath: null,
  createdAt: "x", lastEventAt: null, pid: 1, exit: null, restarts: [],
  conn: { id: "a", name: "A", fp: "fp-AA", source: "list", api: "openai", routed: true, ...(gw ? { gw } : {}), at: "x" },
});

class Probe extends ManagerRegistry {
  env(r: ManagerRecord) { return this.connEnv(r, {}); }
  stale(r: ManagerRecord) { return this.connStale(r); }
}
function reg(recs: ManagerRecord[], gwPort: { n: number }) {
  const port = memPort([openai]);
  const base = port.env;
  port.env = (b, e) => ({ ...base(b, e), ANTHROPIC_BASE_URL: GW(gwPort.n) }); // the gateway's current address
  const r = new Probe({
    claudeBin: ["bun", "fake"], approvals: new Approvals({ timeoutMin: 0, audit: () => null }), settings: { ...MANAGERS_DEFAULTS },
    onEvent: () => undefined, loadSnapshot: () => null, state: { version: 1, managers: recs, pins: {} }, save: () => undefined, log: () => undefined,
  });
  r.useConnections(port);
  return r;
}

describe("the gateway stamp", () => {
  test("a spawn onto the gateway stamps its base URL", () => {
    const r = rec();
    reg([r], { n: 5000 }).env(r);
    expect(r.conn?.gw).toBe(GW(5000));
  });

  test("a chat stamped with the current gateway URL is not stale", () => {
    const r = rec(GW(5000));
    expect(reg([r], { n: 5000 }).stale(r)).toBe(false);
  });

  test("a chat stamped with an old host process's gateway URL is stale", () => {
    const r = rec(GW(4000));
    expect(reg([r], { n: 5000 }).stale(r)).toBe(true);
  });

  test("an old stamp without gw is not stale (nothing to compare)", () => {
    const r = rec();
    expect(reg([r], { n: 5000 }).stale(r)).toBe(false);
  });

  test("applyConnections at boot finds no running child to restart without throwing", async () => {
    const r = rec(GW(4000));
    expect(await reg([r], { n: 5000 }).applyConnections()).toEqual({ restarted: 0, pending: 0 });
  });
});
