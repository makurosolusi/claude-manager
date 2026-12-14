import { afterEach, describe, expect, test } from "bun:test";
import type { ManagerRegistry } from "../src/host/manager.registry.ts";
import { memPort, tokenEntry } from "./connection.port.fixture.ts";
import { T0, termSetup } from "./manager.terminal.fixture.ts";
import { useTempHome } from "./test.home.ts";

// A terminal-mode chat with its only connection marked exhausted: the owner's message still starts the TUI on it (the
// terminal start picks its connection too), an app turn does not.

const ctx = useTempHome();
const regs: ManagerRegistry[] = [];
afterEach(async () => {
  for (const r of regs.splice(0)) await r.stopAll();
});
const TOKEN = "sk-term-token-AA"; // test-only

describe("terminal mode with an exhausted connection", () => {
  test("the owner's message starts the terminal on the exhausted connection; an app turn is refused", async () => {
    const s = termSetup(regs, ctx.home);
    const port = memPort([tokenEntry("a", TOKEN)]);
    s.reg.useConnections(port);
    const m = await s.terminal();
    await s.reg.stop(m.id);
    port.health_.set("a", { fp: "fp-AA", status: "exhausted", until: new Date(T0 + 10 * 3_600_000).toISOString() });
    const spawnsBefore = s.ptyEnvs.length;
    await expect(s.reg.send(m.id, "a worker report", crypto.randomUUID(), "app")).rejects.toThrow("exhausted");
    expect(s.ptyEnvs.length).toBe(spawnsBefore);
    await s.reg.send(m.id, "owner here", crypto.randomUUID(), "owner", [], "owner", { ownerTry: true });
    expect(s.ptyEnvs.length).toBe(spawnsBefore + 1);
    expect(s.ptyEnvs.at(-1)!.ANTHROPIC_AUTH_TOKEN).toBe(TOKEN);
    expect(s.rec(m.id)).toMatchObject({ mode: "terminal", conn: { id: "a", source: "list" } });
  });
});
