import { expect, test } from "bun:test";
import { importHostEnv } from "../src/host/connection.hostenv.ts";
import { wireConnections } from "../src/host/connection.wiring.ts";
import { useTempHome } from "./test.home.ts";

// Browser run (Settings > Claude Code > Connections): after "Add from host environment" the blue "claude-manager's own
// environment has ANTHROPIC_AUTH_TOKEN …5678·f0a0111f" banner stays, with its button; a second click only answers
// "that token is already listed as Host environment". The host already knows which env credentials are listed
// (hostEnvIgnored, used for the health hint), but `connections.hostEnv` answers every credential in the env.
useTempHome();
const HOST = { ANTHROPIC_AUTH_TOKEN: "sk-test-env-bbbbbbbbbb5678", ANTHROPIC_BASE_URL: "http://127.0.0.1:9" }; // test-only

test("connections.hostEnv does not offer a credential that is already in the list", async () => {
  const w = wireConnections({ useConnections: () => undefined, onManagerExit: () => undefined, list: () => [] } as never, { notify: () => undefined, log: () => undefined, env: HOST });
  try {
    const call = w.handlers["connections.hostEnv"] as (a: Record<string, never>) => { found: { name: string }[] } | Promise<{ found: { name: string }[] }>;
    expect((await call({})).found.map((f) => f.name)).toEqual(["ANTHROPIC_AUTH_TOKEN"]);
    importHostEnv(HOST);
    expect((await call({})).found).toEqual([]);
  } finally {
    w.dispose();
  }
});
