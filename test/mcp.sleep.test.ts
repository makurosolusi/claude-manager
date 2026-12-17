import { describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../src/config/config.store.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { sleepTool } from "../src/mcp/mcp.sleep.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import { setProtect } from "../src/policy/policy.service.ts";
import { readSleepEvents } from "../src/policy/sleep.events.ts";
import { useTempHome } from "./test.home.ts";

// The `sleep` MCP tool in a temp HOME (the agent default project is home, which must exist as a folder there).

const ctx = useTempHome();
const tool = sleepTool({ managerId: "m1" });
async function call(args: Record<string, unknown>) {
  const r = await tool.handler(args);
  return { error: r.isError === true, text: r.content[0]!.text };
}

async function enforced() {
  mkdirSync(join(ctx.home, ".git"), { recursive: true });
  await install(resolveTarget("user"), await loadConfig());
  await applyPolicy((c) => setProtect(c, "ask"));
}

describe("the sleep tool", () => {
  test("status, on, extend and off for a manager; the state line says who and why", async () => {
    await enforced();
    expect(await call({ action: "status" })).toEqual({ error: false, text: "The owner is awake (sleep mode is off)." });
    const on = await call({ action: "on", for: "3h", reason: "overnight refactor" });
    expect(on.error).toBe(false);
    expect(on.text).toMatch(/^Asleep until \d\d:\d\d, started by manager:m1\. Reason: overnight refactor\./);
    expect((await call({ action: "extend", for: "6h", reason: "still running" })).error).toBe(false);
    expect((await call({ action: "off", reason: "finished" })).text).toContain("awake");
    expect(readSleepEvents().map((e) => e.action)).toEqual(["on", "extend", "off"]);
  });

  test("bad calls come back as tool errors: no reason, no end, too long, unknown action", async () => {
    await enforced();
    expect(await call({ action: "on", for: "3h" })).toMatchObject({ error: true });
    expect((await call({ action: "on", until: "off", reason: "x" })).text).toMatch(/Only the owner/);
    expect((await call({ action: "on", for: "30h", reason: "x" })).text).toMatch(/longer than 24 h/);
    expect((await call({ action: "nap" })).text).toMatch(/unknown action/);
  });
});
