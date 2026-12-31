import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { runGroup } from "../src/commands/app.command.ts";
import { installCommand } from "../src/commands/install.command.ts";
import { runPolicy } from "../src/commands/policy.command.ts";
import { configPath, loadConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { appTools } from "../src/mcp/mcp.app.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import { markActor } from "../src/server/access.guard.ts";
import { routePolicyWrite } from "../src/server/policy.write.api.ts";
import { currentEtag } from "../src/policy/policy.apply.ts";
import { loadManifest } from "../src/install/install.manifest.ts";
import { runDevices } from "../src/commands/devices.command.ts";
import { runUninstall } from "../src/commands/uninstall.command.ts";
import { decide, nodePolicyFs, parseSnapshot } from "../src/policy/policy.eval.ts";
import { policySnapshotPath } from "../src/policy/policy.paths.ts";
import { setCell, setProtect } from "../src/policy/policy.service.ts";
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
  expect((await preset(["use", "auto"])).code).toBe(0); // a new install already skips permissions; these tests are about switching that on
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
    for (const d of ["ask", "default", "allow"]) expect([d, (await policySet(["main", "shell", d], AGENT, yes)).text]).toEqual([d, expect.stringContaining("Only the owner")]);
    expect(await cells()).toEqual({ main: { shell: "deny" } });
  });

  test("the owner's hand-set cells: no weaker value in effect or in a stored preset, stronger is open", async () => {
    await owner("coder", "web", "deny");
    await owner("main", "push", "ask");
    const refused = async (args: string[]) => expect([args, (await preset(args, AGENT, yes)).text]).toEqual([args, expect.stringContaining("Only the owner")]);
    for (const d of ["default", "allow"]) expect((await policySet(["main", "push", d], AGENT)).text).toContain("Only the owner");
    expect((await preset(["create", "--name", "Mine", "--mode", "plan", "--use", "true"], {}, yes)).code).toBe(0);
    await refused(["edit", "Mine", "--cells", "coder.web=ask,main.push=ask"]);
    await refused(["edit", "Mine", "--cells", "none"]);
    await refused(["use", "plan"]);
    await refused(["delete", "Mine", "--yes"]);
    await refused(["create", "--name", "Empty", "--from", "plan", "--use", "true"]);
    await refused(["edit", "Mine", "--cells", "coder.web=deny,main.push=ask,main.delete=default"]); // would silence a guarded cell
    expect((await preset(["create", "--name", "Kept", "--from", "Mine"], AGENT)).code).toBe(0);
    await refused(["delete", "Kept", "--yes"]); // stored cells count too
    expect((await preset(["edit", "Mine", "--cells", "coder.web=deny,main.push=deny"], AGENT)).code).toBe(0);
    await refused(["undo"]); // back to ask
    expect(await cells()).toEqual({ coder: { web: "deny" }, main: { push: "deny" } });
  });

  test("a role with the owner's cells can't be disabled or deleted into the unknown row", async () => {
    await owner("coder", "web", "deny");
    const app = (args: string[], env: NodeJS.ProcessEnv) => run(() => runGroup("agents", args, { out: () => {}, env, ask: null, ensure: (async () => ({})) as never }));
    expect((await app(["disable", "coder"], AGENT)).text).toContain("Only the owner");
    expect((await app(["disable", "reviewer"], AGENT)).code).toBe(0);
    expect((await app(["create", "--name", "ui", "--description", "d"], AGENT)).code).toBe(0);
    await owner("ui", "web", "ask");
    expect((await app(["delete", "ui", "--yes"], AGENT)).text).toContain("Only the owner");
    expect((await loadConfig()).disabledRoles).toEqual(["reviewer"]);
  });

  test("roles gained or lost are compared with the unknown row; without cells nothing is refused", async () => {
    const app = (...args: string[]) => run(() => runGroup("agents", args, { out: () => {}, env: AGENT, ask: null, ensure: (async () => ({})) as never }));
    expect((await app("disable", "coder")).code).toBe(0);
    expect((await app("enable", "coder")).code).toBe(0);
    await owner("unknown", "web", "deny");
    expect((await app("create", "--name", "ui", "--description", "d")).text).toContain("Only the owner"); // would leave unknown's deny
    await owner("coder", "web", "deny");
    expect((await app("disable", "coder")).code).toBe(0); // unknown is as strict
    expect((await app("enable", "coder")).code).toBe(0);
    await owner("unknown", "web", "default");
    expect((await app("disable", "coder")).text).toContain("Only the owner");
    await owner("unknown", "push", "allow");
    expect((await app("disable", "reviewer")).text).toContain("Only the owner"); // would gain unknown's allow
  });

  test("role changes stay open after the owner edits the mode away from Skip by hand", async () => {
    expect((await preset(["use", "skip", "--confirm", "true"], {}, yes)).code).toBe(0);
    writeFileSync(userPath(), JSON.stringify({ ...JSON.parse(readFileSync(userPath(), "utf8")), permissions: { defaultMode: "plan" } }));
    expect((await run(() => runGroup("agents", ["disable", "coder"], { out: () => {}, env: AGENT, ask: null, ensure: (async () => ({})) as never }))).code).toBe(0);
    expect((await preset(["use", "skip", "--confirm", "true"], AGENT, yes)).text).toContain("Only the owner");
  });

  test("a config the checks can't read never blocks the owner's uninstall, nor anyone's dry run", async () => {
    const c = await loadConfig();
    await Bun.write(configPath(), JSON.stringify({ ...c, policy: { ...c.policy, overrides: { coder: null }, presets: { custom: [null] } } }));
    expect((await run(() => runUninstall(["--dry-run"], { env: AGENT }))).code).toBe(0);
    expect((await run(() => runUninstall([], { env: {} }))).code).toBe(0);
  });

  test("uninstall and devices pair are refused;the owner's uninstall needs no terminal", async () => {
    const uninstall = (args: string[], env: NodeJS.ProcessEnv) => run(() => runUninstall(args, { env }));
    expect((await run(() => runDevices(["pair"], { env: AGENT }))).text).toContain("Only the owner");
    await applyPolicy((c) => setProtect(c, "ask"));
    expect((await uninstall([], AGENT)).text).toContain("Only the owner");
    await applyPolicy((c) => setProtect(c, "off"));
    await owner("coder", "web", "deny");
    expect((await uninstall([], AGENT)).text).toContain("Only the owner");
    expect((await uninstall(["--dry-run"], AGENT)).code).toBe(0);
    expect((await uninstall([], {})).code).toBe(0);
  });

  test("without cells or protection an agent may uninstall", async () => {
    expect((await run(() => runUninstall([], { env: AGENT }))).code).toBe(0);
  });

  test("a deny names no command the agent may not run", async () => {
    await owner("main", "web", "deny");
    await applyPolicy((c) => setProtect(c, "ask"));
    const snap = parseSnapshot(readFileSync(policySnapshotPath(), "utf8"));
    for (const [tool_name, tool_input] of [["WebSearch", { query: "x" }], ["Bash", { command: "git push" }]] as const) {
      const { reason } = decide({ tool_name, tool_input, session_id: "s", cwd: ctx.home } as never, snap, nodePolicyFs);
      expect(reason).toContain("the owner");
      expect(reason).not.toContain("claude-manager policy");
      expect(reason).not.toContain("claude-manager protect");
    }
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
    expect([await cells(), mode()]).toEqual([{}, "auto"]);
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
    expect(mode()).toBe("auto");
    const asked: string[] = [];
    expect((await preset(["use", "skip", "--confirm", "true"], {}, (q) => (asked.push(q), false))).text).toContain("nothing changed");
    expect([mode(), asked.length]).toEqual(["auto", 1]);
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
    expect((await policySet(["main", "web", "default"])).text).toContain("terminal"); // lifting a cell is loosening
    expect((await policySet(["main", "web", "default"], {}, yes)).code).toBe(0);
    expect((await preset(["use", "plan"], {}, never)).code).toBe(0);
  });
});
