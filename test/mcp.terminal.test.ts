import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import type { Api } from "../src/control/control.types.ts";
import { handleMessage } from "../src/mcp/mcp.server.ts";
import { terminalTools } from "../src/mcp/mcp.terminal.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import type { PolicySnapshot } from "../src/policy/policy.types.ts";
import { plainTail, runBytes, shellQuote, suggestBytes } from "../src/server/workspace.shells.agent.ts";
import { makeShellsModule } from "../src/server/workspace.shells.api.ts";
import { createShellRegistry, type ShellEvent } from "../src/server/workspace.shells.ts";
import { BASE, makeProject, PORT, RW, TOKEN, write } from "./claude.fixture.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Registered before useTempHome's hooks on purpose: the shells must be closed before its leak guard looks for running processes.
let open: { registry: ReturnType<typeof createShellRegistry>; project: string }[] = [];
afterEach(async () => {
  // A shell that has run a command can take seconds to die of SIGHUP alone (staged stop), so ask it to exit first.
  for (const { registry, project } of open) for (const i of registry.list(project)) registry.write(i.id, Buffer.from("\x03exit\r"));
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

const MANAGER = "mgr-12345678-aaaa";
const STRANGER = "mgr-other-0001";
const DENY_PUSH = () => snapshotFor("ask", { main: { push: "deny" } });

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
  const other = makeProject(ctx.home, "elsewhere").cwd;
  const registry = createShellRegistry();
  const mod = makeShellsModule(registry, {
    lookup: async (id) => (id === MANAGER ? { cwd: project, callName: "beo" } : id === STRANGER ? { cwd: other } : null),
    snapshot: () => snapshot,
  });
  const raw: Api = async (method, path, body) => {
    const url = new URL(`${BASE}${path}`);
    const res = method === "GET" ? await mod.read(db, url, new Request(url, { headers: { "x-cm-token": TOKEN, "sec-fetch-site": "same-origin" } }), RW, PORT) : await write(mod, db, method, path, body);
    if (!res) throw new Error(`no route answered ${method} ${path}`);
    return { status: res.status, body: await res.json() };
  };
  const toolsFor = (managerId: string) => terminalTools({ managerId, project: cwd }, { api: () => raw });
  const callOn = async (tools: ReturnType<typeof toolsFor>, name: string, args: Record<string, unknown>) => {
    const r = (await handleMessage(tools, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as { result: { content: { text: string }[]; isError?: boolean } };
    return { error: r.result.isError === true, text: r.result.content[0]!.text };
  };
  const mine = toolsFor(MANAGER);
  const tool = (name: string, args: Record<string, unknown> = {}) => callOn(mine, name, args);
  const json = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await tool(name, args);
    if (r.error) throw new Error(`${name} failed: ${r.text}`);
    return JSON.parse(r.text);
  };
  const text = async (id: string) => (await json("terminal_read", { terminal: id, lines: 400 })).text as string;
  const prompt = (id: string) => until(async () => (await text(id)).length > 0, "the first prompt"); // a shell closed or interrupted while it starts up is slow to stop
  /** The owner's own terminal (no agent owns it). */
  const ownerShell = async () => {
    const info = registry.start(project);
    await prompt(info.id);
    return info;
  };
  const s = { registry, project, raw, tool, json, text, prompt, ownerShell, toolsFor, callOn, query: `root=${encodeURIComponent(cwd)}` };
  open.push(s);
  return s;
}
const seen = (events: ShellEvent[]) => events.flatMap((e) => (e.type === "sh.hint" && e.hint.kind === "agent-input" ? [e.hint] : []));
const auditLines = () =>
  (existsSync(policyAuditFilePath()) ? readFileSync(policyAuditFilePath(), "utf8") : "").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { rule: string; decision: string; session_id: string; detail?: { target?: string; command?: string; manager?: string } });

describe("pure rules", () => {
  test("plainTail keeps the last lines, drops colours and cursor codes, keeps a rewritten line's final state", () => {
    const raw = new TextEncoder().encode("one\r\n\x1b[31mtwo\x1b[0m\r\nprogress 10%\rprogress 90%\r\n\x1b]0;title\x07three\r\n\r\n");
    expect(plainTail(raw, 3)).toBe("two\nprogress 90%\nthree");
    expect(plainTail(raw, 400)).not.toContain("\x1b");
  });
  test("a run is one quoted `bash -c` argument; control characters other than line breaks are refused", () => {
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
    const r = runBytes("echo a\necho 'b'");
    expect(r.ok && r.data.toString()).toBe(`\x15command bash -c 'echo a\necho '\\''b'\\'''\r`);
    for (const bad of ["echo hi\rgit push", "gitx\x7f push", "echo x\x15git push", "\x1b[200~git push", "a\tb", "a\x9bb", "", "   "]) expect(runBytes(bad)).toMatchObject({ ok: false });
  });
  test("a suggestion has no Enter, no line break and no control character", () => {
    const r = suggestBytes("npm test");
    expect(r.ok && r.data.toString()).toBe("\x15npm test");
    for (const bad of ["npm test\n", "npm test\r", "a\tb", "\x1b[A", ""]) expect(suggestBytes(bad)).toMatchObject({ ok: false });
  });
});

describe("agent terminals", () => {
  test("open makes a tab owned by the manager; list says who opened each and what is yours; rename only your own", async () => {
    const s = setup();
    const owners = await s.ownerShell();
    const opened = await s.json("terminal_open", { name: "kopi" });
    expect(opened.id).toMatch(/^sh-/);
    expect(opened).toMatchObject({ name: "kopi", cwd: s.project });
    const listed = await s.json("terminal_list");
    expect(listed.map((i: { name: string; owner: string | null; yours: boolean }) => [i.name, i.owner, i.yours]).sort()).toEqual([[owners.title, null, false], ["kopi", "beo", true]].sort());
    const page = await s.raw("GET", `/api/workspace/shells?${s.query}`); // what the owner's terminal panel gets for the badge
    expect(page).toMatchObject({ status: 200 });    expect((page.body as { items: { id: string; owner?: unknown }[] }).items.find((i) => i.id === opened.id)!.owner).toEqual({ managerId: MANAGER, name: "beo" });
    expect(await s.json("terminal_rename", { terminal: "KOPI", name: "teh" })).toEqual({ id: opened.id, name: "teh" });
    const refused = await s.tool("terminal_rename", { terminal: owners.id, name: "mine" });
    expect(refused.error).toBe(true);
    expect(refused.text).toContain("only the owner renames");
    expect((await s.tool("terminal_rename", { terminal: "teh", name: "" })).error).toBe(true);
  });

  test("run executes one allowed command in the manager's own terminal, opened on demand, and tells the owner", async () => {
    const s = setup();
    const events: ShellEvent[] = [];
    const first = await s.json("terminal_run", { command: "printf 'red-%s\\n' ok" });
    expect(first).toMatchObject({ sent: true });
    s.registry.subscribe(first.id, (e) => events.push(e));
    await until(async () => (await s.text(first.id)).includes("red-ok"), "output");
    expect(s.registry.list(s.project)[0]!.owner).toEqual({ managerId: MANAGER, name: "beo" });
    expect((await s.json("terminal_run", { command: "echo again-$((20+22))" })).id).toBe(first.id); // the same terminal, not a second one
    await until(async () => (await s.text(first.id)).includes("again-42"), "second run");
    expect(s.registry.list(s.project)).toHaveLength(1);
    expect((await s.json("terminal_read", { terminal: first.id })).text).not.toContain("\x1b");
    expect(seen(events)).toEqual([{ kind: "agent-input", by: "beo", verb: "ran", text: "echo again-$((20+22))" }]);
  });

  test("a denied command runs nothing and opens nothing; continuation and quote tricks are judged as the whole command", async () => {
    const s = setup(DENY_PUSH());
    for (const command of ["git push origin main", "gi\\\nt push origin main", `echo "x"; git push origin main`, "echo hi\ngit push origin main"]) {
      const r = await s.tool("terminal_run", { command });
      expect(r.error).toBe(true);
      expect(r.text).toContain("refused by your rules");
    }
    expect(s.registry.list(s.project)).toEqual([]); // not even a terminal was opened
    const own = await s.json("terminal_open");
    await s.prompt(own.id);
    // An open quote is one argument of its own `bash -c`: a syntax error there, never joined to the next command.
    await s.json("terminal_run", { terminal: own.id, command: 'echo "unterminated' });
    await until(async () => /EOF|unexpected/i.test(await s.text(own.id)), "the syntax error");
    await s.json("terminal_run", { terminal: own.id, command: "echo after-$((1+1))\nprintf '%s\\n' \"it's fine\"" });
    await until(async () => (await s.text(own.id)).includes("it's fine"), "multi-line run with a quote");
    expect(await s.text(own.id)).toContain("after-2");
    expect((await s.tool("terminal_run", { terminal: own.id, command: "echo a\rgit push" })).text).toContain("control characters");
  });

  test("with protection off nothing is refused", async () => {
    const s = setup(null);
    const r = await s.json("terminal_run", { command: "echo free-$((1+1))" });
    await until(async () => (await s.text(r.id)).includes("free-2"), "output");
  });

  test("ctrl-c stops what runs, and the next run works", async () => {
    const s = setup();
    const own = await s.json("terminal_open");
    await s.prompt(own.id);
    await s.json("terminal_run", { terminal: own.id, command: "sleep 30" });
    await Bun.sleep(300);
    expect(await s.json("terminal_interrupt", { terminal: own.id })).toMatchObject({ sent: true });
    await s.json("terminal_run", { terminal: own.id, command: "echo back-$((20+22))" });
    await until(async () => (await s.text(own.id)).includes("back-42"), "prompt after ctrl-c");
  });
});

describe("the owner's terminals", () => {
  test("an agent can read, suggest and press ctrl-c there, and run nothing", async () => {
    const s = setup();
    const owners = await s.ownerShell();
    const events: ShellEvent[] = [];
    s.registry.subscribe(owners.id, (e) => events.push(e));
    const run = await s.tool("terminal_run", { terminal: owners.id, command: "echo intruder-$((1+1))" });
    expect(run.error).toBe(true);
    expect(run.text).toContain("owner's terminal");
    const free = await s.raw("POST", `/api/workspace/shells?${s.query}&as=${MANAGER}`, { id: owners.id, text: "echo free" });
    expect(free.status).toBe(400);
    for (const key of ["enter", "esc", "tab", "up"]) expect((await s.raw("POST", `/api/workspace/shells?${s.query}&as=${MANAGER}`, { id: owners.id, key })).status).toBe(400);
    await s.json("terminal_suggest", { terminal: owners.id, command: "echo SUGG-$((1+1))" });
    await Bun.sleep(400);
    const shown = await s.text(owners.id);
    expect(shown).toContain("echo SUGG-$((1+1))"); // on the line for the owner to read
    expect(shown).not.toContain("SUGG-2"); // and never sent
    expect(shown).not.toContain("intruder-2");
    expect(seen(events)).toEqual([{ kind: "agent-input", by: "beo", verb: "suggests", text: "echo SUGG-$((1+1))" }]);
    for (const bad of ["echo a\n", "echo a\r", "echo a\x1b[A"]) expect((await s.tool("terminal_suggest", { terminal: owners.id, command: bad })).error).toBe(true);
    expect(await s.json("terminal_interrupt", { terminal: owners.id })).toMatchObject({ sent: true });
    expect((await s.json("terminal_read", { terminal: "durian-none".replace(/.*/, owners.title), lines: 5 })).id).toBe(owners.id); // read by name
  });

  test("the route checks every caller: no manager, an unknown one, another project's manager, a direct post", async () => {
    const s = setup(DENY_PUSH());
    const own = await s.json("terminal_open");
    const path = (as?: string, extra = "") => `/api/workspace/shells?${s.query}${as ? `&as=${as}` : ""}${extra}`;
    expect((await s.raw("GET", path(undefined, `&id=${own.id}`))).status).toBe(403); // reading output is for a named manager
    expect((await s.raw("POST", path("nobody-1"), { id: own.id, run: "echo a" })).status).toBe(404);
    const stranger = await s.raw("POST", path(STRANGER), { id: own.id, run: "echo a" });
    expect(stranger.status).toBe(403);
    expect((stranger.body as { error: string }).error).toContain("another project");
    expect((await s.raw("POST", path(MANAGER), { id: own.id, run: "git push" })).status).toBe(403); // a direct post is judged like the tool's
    const before = s.registry.list(s.project).length;
    expect((await s.raw("POST", path(undefined), { id: own.id, run: "echo a" })).status).toBe(201); // without `as` it is the page's create: a new shell, nothing run
    expect(s.registry.list(s.project)).toHaveLength(before + 1);
    expect((await s.callOn(s.toolsFor(STRANGER), "terminal_list", {})).text).toContain("another project");
  });

  test("every call is audited with the manager, the terminal and the text; a refusal is a deny", async () => {
    const s = setup(DENY_PUSH());
    const owners = await s.ownerShell();
    const own = await s.json("terminal_run", { command: "echo audited-$((1+1))" });
    await s.tool("terminal_run", { terminal: own.id, command: "git push origin main" });
    await s.tool("terminal_run", { terminal: owners.id, command: "echo nope" });
    await s.json("terminal_suggest", { terminal: owners.id, command: "ls" });
    const mine = auditLines().filter((l) => l.session_id === MANAGER);
    expect(mine.map((l) => [l.rule.replace("manager-change:", ""), l.decision])).toEqual([
      ["terminal_run", "allow"], ["terminal_run", "deny"], ["terminal_run", "deny"], ["terminal_suggest", "allow"],
    ]);
    expect(mine[0]!.detail).toMatchObject({ target: `${own.name} (${own.id})`, command: expect.stringContaining("audited"), manager: MANAGER });
    expect(mine[1]!.detail!.command).toContain("git push");
    expect(mine[3]!.detail!.target).toBe(`${owners.title} (${owners.id})`);
  });

  test("a dashboard that is not running is a tool error naming it", async () => {
    const tools = terminalTools({ managerId: "m1" }, { api: () => { throw new Error("the dashboard is not running; start it with: claude-manager dashboard"); } });
    const r = (await handleMessage(tools, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "terminal_list", arguments: {} } })) as { result: { isError?: boolean; content: { text: string }[] } };
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0]!.text).toContain("dashboard is not running");
  });
});
