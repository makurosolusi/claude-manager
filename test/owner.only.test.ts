import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { runGroup } from "../src/commands/app.command.ts";
import { installCommand } from "../src/commands/install.command.ts";
import { runPolicy } from "../src/commands/policy.command.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { appTools } from "../src/mcp/mcp.app.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import { markActor } from "../src/server/access.guard.ts";
import { routePolicyWrite } from "../src/server/policy.write.api.ts";
import { currentEtag } from "../src/policy/policy.apply.ts";
import { loadManifest } from "../src/install/install.manifest.ts";
import { setCell } from "../src/policy/policy.service.ts";
import { useTempHome } from "./test.home.ts";

// New allow cells and skip permissions come from the owner: a dashboard click, or a yes typed in a terminal.

const ctx = useTempHome();
const AGENT = { CLAUDE_CODE_SESSION_ID: "s-1" };
const userPath = () => join(ctx.claude, "settings.json");
const mode = () => JSON.parse(readFileSync(userPath(), "utf8")).permissions?.defaultMode;
const policy = async () => (await loadConfig()).policy!;
const cells = async () => (await policy()).overrides;
const owner = (row: string, cap: string, d: string) => applyPolicy((c) => setCell(c, row, cap, d)); // no caller = the owner's page
let db: Database;
beforeEach(async () => {
  db = openDb();
  mkdirSync(ctx.claude, { recursive: true });
  writeFileSync(userPath(), "{}");
  const log = spyOn(console, "log").mockImplementation(() => {});
  try { await installCommand.run([]); } finally { log.mockRestore(); }
});
afterEach(() => db.close());

type Ask = ((q: string) => boolean) | null;
async function run(fn: () => Promise<number>) {
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    return { code: await fn(), text: "" };
  } catch (err) {
    if (!(err instanceof CliError)) throw err;
    return { code: err.exitCode || 1, text: err.message };
  } finally {
    log.mockRestore();
  }
}
const preset = (args: string[], env: NodeJS.ProcessEnv = {}, ask: Ask = null) => run(() => runGroup("preset", args, { out: () => {}, env, ask, ensure: (async () => ({})) as never }));
const policySet = (args: string[], env: NodeJS.ProcessEnv = {}, ask: Ask = null) => run(() => runPolicy(["set", ...args], { env, ask }));
const yes = () => true;

describe("an agent caller", () => {
  test("policy set: allow is refused, everything else is open", async () => {
    expect((await policySet(["main", "shell", "allow"], AGENT, yes)).text).toContain("Only the owner");
    expect(await cells()).toEqual({});
    expect((await policySet(["main", "shell", "deny"], AGENT)).code).toBe(0);
    expect(await cells()).toEqual({ main: { shell: "deny" } });
    expect((await policySet(["main", "shell", "default"], AGENT)).code).toBe(0);
  });

  test("preset create and edit: no new allow, in use or stored", async () => {
    for (const extra of [["--use", "true"], []]) {
      expect((await preset(["create", "--name", "Fast", "--cells", "main.shell=allow", ...extra], AGENT, yes)).text).toContain("Only the owner");
    }
    expect((await preset(["create", "--name", "Speed", "--mode", "bypassPermissions"], AGENT, yes)).text).toContain("Only the owner");
    expect((await policy()).presets!.custom).toEqual([]);
    expect((await preset(["create", "--name", "Mine", "--mode", "plan", "--cells", "main.shell=deny", "--use", "true"], AGENT)).code).toBe(0);
    expect((await preset(["edit", "Mine", "--cells", "main.shell=allow"], AGENT, yes)).text).toContain("Only the owner");
    expect((await preset(["edit", "Mine", "--mode", "bypassPermissions", "--confirm", "true"], AGENT, yes)).text).toContain("Only the owner");
    expect(await cells()).toEqual({ main: { shell: "deny" } });
  });

  test("the owner's preset with allow cells: no use, no duplicate, no undo back to it; a switch away keeps it", async () => {
    expect((await preset(["create", "--name", "Open", "--cells", "main.shell=allow", "--use", "true"], {}, yes)).code).toBe(0);
    expect((await preset(["edit", "Open", "--notes", "x"], AGENT)).code).toBe(0); // already the owner's
    expect((await preset(["use", "plan"], AGENT)).code).toBe(0);
    expect((await preset(["undo"], AGENT, yes)).text).toContain("Only the owner");
    expect((await preset(["use", "Open"], AGENT, yes)).text).toContain("Only the owner");
    expect((await preset(["create", "--name", "Copy", "--from", "Open"], AGENT, yes)).text).toContain("Only the owner");
    expect(await cells()).toEqual({});
    expect(mode()).toBe("plan");
  });

  test("hand-set allow cells the owner made are kept as a preset when an agent switches", async () => {
    await owner("coder", "push", "allow");
    expect((await preset(["use", "plan"], AGENT)).code).toBe(0);
    expect((await policy()).presets!.custom).toMatchObject([{ name: "My settings", overrides: { coder: { push: "allow" } } }]);
  });

  test("app_change over MCP is the same", async () => {
    const tool = appTools({ managerId: "m1" }).find((t) => t.name === "app_change")!;
    const r = await tool.handler({ op: "preset.create", input: { name: "Fast", cells: ["main.shell=allow"], use: true } } as never);
    expect(JSON.stringify(r)).toContain("Only the owner");
    const skip = await tool.handler({ op: "preset.use", input: { preset: "skip", confirm: true } } as never);
    expect(JSON.stringify(skip)).toContain("Only the owner");
    expect([await cells(), mode()]).toEqual([{}, undefined]);
  });

  test("PUT and PATCH of the policy API: refused for an agent, one step for the owner's page", async () => {
    const send = async (method: string, path: string, body: unknown, by?: string) => {
      const etag = await currentEtag(await loadConfig(), await loadManifest());
      const base = "http://127.0.0.1:5757";
      const req = new Request(base + path, { method, headers: { origin: base, "x-cm-token": "t".repeat(64), "content-type": "application/json", "if-match": etag }, body: JSON.stringify(body) }); // test-only token
      if (by) markActor(req, by);
      return (await routePolicyWrite(req, db, path, { readOnly: false, token: "t".repeat(64) }, 5757)).status;
    };
    expect(await send("PATCH", "/api/policy/rows/main", { shell: "allow" }, "manager:m1")).toBe(409);
    expect(await send("PUT", "/api/policy", { overrides: { main: { shell: "allow" } } }, "manager:m1")).toBe(409);
    expect(await send("PATCH", "/api/policy/rows/main", { shell: "ask" }, "manager:m1")).toBe(200);
    expect(await send("PATCH", "/api/policy/rows/main", { shell: "allow" })).toBe(200);
    expect(await cells()).toEqual({ main: { shell: "allow" } });
  });
});

describe("the command line without an agent's env", () => {
  test("skip needs a yes in a terminal; --confirm alone is not enough", async () => {
    expect((await preset(["use", "skip", "--confirm", "true"])).text).toContain("terminal");
    expect(mode()).toBeUndefined();
    const asked: string[] = [];
    expect((await preset(["use", "skip", "--confirm", "true"], {}, (q) => (asked.push(q), false))).text).toContain("nothing changed");
    expect([mode(), asked.length]).toEqual([undefined, 1]);
    expect(asked[0]).toContain("skip permissions");
    expect((await preset(["use", "skip", "--confirm", "true"], {}, yes)).code).toBe(0);
    expect(mode()).toBe("bypassPermissions");
  });

  test("an allow cell needs it too; a cell that loosens nothing asks nothing", async () => {
    const never = () => { throw new Error("asked"); };
    expect((await policySet(["main", "shell", "allow"])).text).toContain("terminal");
    expect((await policySet(["main", "shell", "allow"], {}, () => false)).text).toContain("nothing changed");
    expect(await cells()).toEqual({});
    expect((await policySet(["main", "shell", "allow"], {}, yes)).code).toBe(0);
    expect((await policySet(["main", "shell", "allow"], {}, never)).code).toBe(0); // already allowed
    expect((await policySet(["main", "web", "ask"], {}, never)).code).toBe(0);
    expect((await preset(["use", "plan"], {}, never)).code).toBe(0);
  });
});
