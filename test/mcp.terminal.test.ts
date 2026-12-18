import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import type { Api } from "../src/control/control.types.ts";
import { handleMessage, type McpTool } from "../src/mcp/mcp.server.ts";
import { terminalTools } from "../src/mcp/mcp.terminal.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import type { PolicySnapshot } from "../src/policy/policy.types.ts";
import { plainTail } from "../src/server/workspace.shells.agent.ts";
import { makeShellsModule } from "../src/server/workspace.shells.api.ts";
import { createShellRegistry, type ShellEvent } from "../src/server/workspace.shells.ts";
import { BASE, makeProject, PORT, RW, TOKEN, write } from "./claude.fixture.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Registered before useTempHome's hooks on purpose: the shells must be closed before its leak guard looks for running processes.
let open: { registry: ReturnType<typeof createShellRegistry>; project: string }[] = [];
afterEach(async () => {
  // A shell that has run a command can take seconds to die of SIGHUP alone (staged stop), so ask it to exit first.
  for (const { registry, project } of open) for (const i of registry.list(project)) registry.write(i.id, Buffer.from("exit\r"));
  await Bun.sleep(150);
  await Promise.all(open.map((o) => o.registry.stopAll()));
  open = [];
});
const ctx = useTempHome();
let shellEnv: string | undefined;
beforeAll(() => {
  shellEnv = process.env.SHELL;
  process.env.SHELL = "/bin/sh";
});
afterAll(() => {
  if (shellEnv === undefined) delete process.env.SHELL;
  else process.env.SHELL = shellEnv;
});

async function until(ok: () => Promise<boolean> | boolean, what: string, ms = 5000) {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(25);
  }
}

/** Real PTY shells in a temp project, reached through the real route module (what the dashboard's loopback route runs). */
function setup(snapshot: PolicySnapshot | null = snapshotFor("ask")) {
  const { db, cwd } = makeProject(ctx.home);
  const project = realpathSync(cwd);
  const registry = createShellRegistry();
  const mod = makeShellsModule(registry);
  const api: Api = async (method, path, body) => {
    const url = new URL(`${BASE}${path}`);
    const res = method === "GET" ? await mod.read!(db, url, new Request(url, { headers: { "x-cm-token": TOKEN, "sec-fetch-site": "same-origin" } }), RW, PORT) : await write(mod, db, method, path, body);
    if (!res) throw new Error(`no route answered ${method} ${path}`);
    return { status: res.status, body: await res.json() };
  };
  const tools = terminalTools({ managerId: "mgr-12345678-aaaa", project: cwd }, { api: () => api, snapshot: () => snapshot });
  const run = async (name: string, args: Record<string, unknown>) => {
    const r = (await handleMessage(tools as McpTool[], { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as { result: { content: { text: string }[]; isError?: boolean } };
    return { error: r.result.isError === true, text: r.result.content[0]!.text };
  };
  const json = async (name: string, args: Record<string, unknown>) => {
    const r = await run(name, args);
    if (r.error) throw new Error(`${name} failed: ${r.text}`);
    return JSON.parse(r.text);
  };
  /** Opens a terminal and waits for its first prompt: a shell closed or interrupted while it still starts up is slow to stop. */
  const openReady = async () => {
    const opened = await json("terminal_open", {});
    await until(async () => (await json("terminal_read", { terminal: opened.id })).text.length > 0, "the first prompt");
    return opened;
  };
  return { registry, project, run, json, openReady };
}

const fresh = (snapshot?: PolicySnapshot | null) => {
  const s = setup(snapshot);
  open.push(s);
  return s;
};

describe("plainTail", () => {
  test("keeps the last lines, drops colours and cursor codes, keeps a rewritten line's final state", () => {
    const raw = new TextEncoder().encode("one\r\n\x1b[31mtwo\x1b[0m\r\nprogress 10%\rprogress 90%\r\n\x1b]0;title\x07three\r\n\r\n");
    expect(plainTail(raw, 3)).toBe("two\nprogress 90%\nthree");
    expect(plainTail(raw, 400)).not.toContain("\x1b");
  });
});

describe("terminal tools", () => {
  test("open, list, rename and read go through the project's shells and find a terminal by name", async () => {
    const s = fresh();
    const opened = await s.json("terminal_open", { name: "kopi" });
    expect(opened).toMatchObject({ id: expect.stringMatching(/^sh-/), name: "kopi", cwd: s.project });
    const listed = await s.json("terminal_list", {});
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: opened.id, name: "kopi", cwd: s.project, alive: true });
    expect(Object.keys(listed[0]).sort()).toEqual(["alive", "cwd", "id", "lastOutputAt", "name"]);
    expect(await s.json("terminal_rename", { terminal: "KOPI", name: "teh" })).toEqual({ id: opened.id, name: "teh" });
    expect((await s.json("terminal_list", {}))[0].name).toBe("teh");
    expect((await s.run("terminal_rename", { terminal: "teh", name: "" })).error).toBe(true);
    const read = await s.json("terminal_read", { terminal: "teh", lines: 5 });
    expect(read).toMatchObject({ id: opened.id, name: "teh", alive: true, lines: 5 });
    const missing = await s.run("terminal_read", { terminal: "durian" });
    expect(missing).toMatchObject({ error: true });
    expect(missing.text).toContain("not found");
  });

  test("send types text and Enter, read returns it as plain text without colour codes, and the owner's viewers get a notice", async () => {
    const s = fresh();
    const { id } = await s.openReady();
    const events: ShellEvent[] = [];
    s.registry.subscribe(id, (e) => events.push(e));
    const sent = await s.json("terminal_send", { terminal: id, text: "printf '\\033[31mred-%s\\033[0m\\n' ok" });
    expect(sent).toMatchObject({ sent: true, id });
    await until(async () => (await s.json("terminal_read", { terminal: id })).text.includes("red-ok"), "printf output");
    const read = await s.json("terminal_read", { terminal: id, lines: 400 });
    expect(read.text).toContain("red-ok");
    expect(read.text).not.toContain("\x1b");
    expect(read.lastOutputAt).toEqual(expect.any(String));
    expect(events.find((e) => e.type === "sh.hint" && e.hint.kind === "agent-input")).toMatchObject({
      hint: { kind: "agent-input", by: "manager mgr-1234", text: expect.stringContaining("printf") },
    });
  });

  test("the notice carries only the first 40 characters; enter=false types without Enter; a control key interrupts", async () => {
    const s = fresh();
    const { id } = await s.openReady();
    const events: ShellEvent[] = [];
    s.registry.subscribe(id, (e) => events.push(e));
    await until(async () => (await s.json("terminal_read", { terminal: id })).text.length > 0, "the first prompt"); // a ctrl-c before the shell is up would kill it
    await s.json("terminal_send", { terminal: id, text: `echo ${"x".repeat(80)}`, enter: false });
    const hint = events.find((e) => e.type === "sh.hint" && e.hint.kind === "agent-input");
    expect(hint && hint.type === "sh.hint" && hint.hint.kind === "agent-input" ? hint.hint.text : "").toHaveLength(40);
    await s.json("terminal_send", { terminal: id, key: "ctrl-c" }); // drops the half-typed line
    await s.json("terminal_send", { terminal: id, text: "echo back-$((20+22))" });
    await until(async () => (await s.json("terminal_read", { terminal: id })).text.includes("back-42"), "prompt after ctrl-c");
    expect((await s.json("terminal_read", { terminal: id })).text.split("\n")).not.toContain("x".repeat(80)); // the cancelled echo never ran
    expect((await s.run("terminal_send", { terminal: id, key: "f13" })).error).toBe(true);
    expect((await s.run("terminal_send", { terminal: id, text: "a", key: "tab" })).error).toBe(true);
    expect((await s.run("terminal_send", { terminal: id })).error).toBe(true);
  });

  test("a text the policy would refuse as a Bash command is not typed, and says why (ask and deny alike)", async () => {
    const s = fresh(snapshotFor("ask", { main: { push: "deny" } }));
    const { id } = await s.openReady();
    const events: ShellEvent[] = [];
    s.registry.subscribe(id, (e) => events.push(e));
    const pushed = await s.run("terminal_send", { terminal: id, text: "git push origin main" });
    expect(pushed.error).toBe(true);
    expect(pushed.text).toContain("terminal_send refused");
    expect(pushed.text).toContain("push");
    expect(pushed.text).toContain("Nothing was typed");
    const secret = await s.run("terminal_send", { terminal: id, text: "echo ok\ncat .env" }); // the second line asks the owner
    expect(secret.error).toBe(true);
    expect(secret.text).toContain("owner's yes");
    const opened = await s.run("terminal_open", { command: "git push" });
    expect(opened.error).toBe(true);
    expect(s.registry.list(s.project)).toHaveLength(1);
    await Bun.sleep(150);
    expect(events.some((e) => e.type === "sh.hint" && e.hint.kind === "agent-input")).toBe(false);
    expect((await s.json("terminal_read", { terminal: id })).text).not.toContain("push");
    expect((await s.run("terminal_send", { terminal: id, key: "enter" })).error).toBe(false); // keys are not commands
  });

  test("with protection off nothing is refused", async () => {
    const s = fresh(null);
    const { id } = await s.openReady();
    expect((await s.run("terminal_send", { terminal: id, text: "echo free-$((1+1))" })).error).toBe(false);
    await until(async () => (await s.json("terminal_read", { terminal: id })).text.includes("free-2"), "output");
  });

  test("an ended terminal refuses input; send, open and rename are audited with the manager and the call", async () => {
    const s = fresh();
    const { id } = await s.openReady();
    await s.json("terminal_send", { terminal: id, text: "exit" });
    await until(async () => (await s.json("terminal_list", {}))[0].alive === false, "exit");
    const late = await s.run("terminal_send", { terminal: id, text: "echo late" });
    expect(late).toMatchObject({ error: true });
    expect(late.text).toContain("not running");
    const audit = existsSync(policyAuditFilePath()) ? readFileSync(policyAuditFilePath(), "utf8") : "";
    const lines = audit.trim().split("\n").map((l) => JSON.parse(l) as { rule: string; decision: string; session_id: string });
    expect(lines.filter((l) => l.rule === "manager-change:terminal_open")).toHaveLength(1);
    expect(lines.filter((l) => l.rule === "manager-change:terminal_send").map((l) => l.decision)).toEqual(["allow", "error"]);
    expect(lines.every((l) => l.session_id === "mgr-12345678-aaaa")).toBe(true);
  });

  test("a dashboard that is not running is a tool error naming it", async () => {
    const tools = terminalTools({ managerId: "m1" }, { api: () => { throw new Error("the dashboard is not running; start it with: claude-manager dashboard"); }, snapshot: () => null });
    const r = (await handleMessage(tools, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "terminal_list", arguments: {} } })) as { result: { isError?: boolean; content: { text: string }[] } };
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0]!.text).toContain("dashboard is not running");
  });
});
