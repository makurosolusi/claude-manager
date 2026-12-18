import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import type { Api } from "../src/control/control.types.ts";
import { handleMessage } from "../src/mcp/mcp.server.ts";
import { terminalTools } from "../src/mcp/mcp.terminal.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import type { PolicySnapshot } from "../src/policy/policy.types.ts";
import { planInput, plainTail } from "../src/server/workspace.shells.agent.ts";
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

const MANAGER = "mgr-12345678-aaaa";
const STRANGER = "mgr-other-0001";

async function until(ok: () => Promise<boolean> | boolean, what: string, ms = 5000) {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(25);
  }
}

/** Real PTY shells in a temp project, reached through the real route module (what the dashboard's loopback route runs). */
function setup(initial: PolicySnapshot | null = snapshotFor("ask")) {
  const { db, cwd } = makeProject(ctx.home);
  const project = realpathSync(cwd);
  const other = makeProject(ctx.home, "elsewhere").cwd;
  let snapshot = initial;
  const registry = createShellRegistry();
  const mod = makeShellsModule(registry, {
    lookup: async (id) => (id === MANAGER ? { cwd: project, callName: "beo" } : id === STRANGER ? { cwd: other } : null),
    snapshot: () => snapshot,
  });
  const raw = async (method: string, path: string, body?: unknown) => {
    const url = new URL(`${BASE}${path}`);
    const res = method === "GET" ? await mod.read(db, url, new Request(url, { headers: { "x-cm-token": TOKEN, "sec-fetch-site": "same-origin" } }), RW, PORT) : await write(mod, db, method, path, body);
    if (!res) throw new Error(`no route answered ${method} ${path}`);
    return { status: res.status, body: await res.json() };
  };
  const api: Api = raw;
  const toolsFor = (managerId: string) => terminalTools({ managerId, project: cwd }, { api: () => api });
  const mine = toolsFor(MANAGER);
  const callOn = async (tools: ReturnType<typeof toolsFor>, name: string, args: Record<string, unknown>) => {
    const r = (await handleMessage(tools, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })) as { result: { content: { text: string }[]; isError?: boolean } };
    return { error: r.result.isError === true, text: r.result.content[0]!.text };
  };
  const run = (name: string, args: Record<string, unknown>) => callOn(mine, name, args);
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
  const s = { registry, project, raw, run, json, openReady, toolsFor, callOn, query: `root=${encodeURIComponent(cwd)}`, setSnapshot: (x: PolicySnapshot | null) => void (snapshot = x) };
  open.push(s);
  return s;
}
const typedLines = (events: ShellEvent[]) => events.filter((e) => e.type === "sh.hint" && e.hint.kind === "agent-input").map((e) => (e.type === "sh.hint" && e.hint.kind === "agent-input" ? e.hint : null));
const auditLines = () =>
  (existsSync(policyAuditFilePath()) ? readFileSync(policyAuditFilePath(), "utf8") : "").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l) as { rule: string; decision: string; session_id: string; detail?: { target?: string; command?: string; manager?: string } });
const typedOutput = async (s: ReturnType<typeof setup>, id: string) => (await s.json("terminal_read", { terminal: id, lines: 400 })).text as string;

describe("plainTail and planInput", () => {
  test("plainTail keeps the last lines, drops colours and cursor codes, keeps a rewritten line's final state", () => {
    const raw = new TextEncoder().encode("one\r\n\x1b[31mtwo\x1b[0m\r\nprogress 10%\rprogress 90%\r\n\x1b]0;title\x07three\r\n\r\n");
    expect(plainTail(raw, 3)).toBe("two\nprogress 90%\nthree");
    expect(plainTail(raw, 400)).not.toContain("\x1b");
  });
  test("planInput refuses every control byte but a line break, and judges whole lines across pieces", () => {
    for (const bad of ["echo hi\rgit push", "gitx\x7f push", "echo x\x15rm -rf /", "\x1b[200~git push\x1b[201~", "a\x00b", "a\x9bb"]) expect(planInput({ text: bad }, "")).toMatchObject({ ok: false });
    expect(planInput({ text: "echo a\necho b" }, "")).toMatchObject({ ok: true, commands: ["echo a", "echo b"], pending: "" });
    const first = planInput({ text: "gi", enter: false }, "");
    expect(first).toMatchObject({ ok: true, commands: [], pending: "gi" });
    expect(planInput({ text: "t push", enter: false }, "gi")).toMatchObject({ ok: true, commands: [], pending: "git push" });
    expect(planInput({ text: " origin" }, "git push")).toMatchObject({ ok: true, commands: ["git push origin"], pending: "" });
    expect(planInput({ key: "enter" }, "git push")).toMatchObject({ ok: true, commands: ["git push"], pending: "" });
    expect(planInput({ key: "ctrl-c" }, "git push")).toMatchObject({ ok: true, commands: [], pending: "" });
    expect(planInput({ key: "esc" }, "git push")).toMatchObject({ ok: true, pending: "git push" });
    expect(planInput({ key: "tab" }, "gi")).toMatchObject({ ok: false });
    expect(planInput({ key: "up" }, "")).toMatchObject({ ok: false });
    expect(planInput({ key: "down" }, "")).toMatchObject({ ok: false });
  });
});

describe("terminal tools", () => {
  test("open, list, rename and read go through the project's shells and find a terminal by name", async () => {
    const s = setup();
    const opened = await s.json("terminal_open", { name: "kopi" });
    expect(opened).toMatchObject({ id: expect.stringMatching(/^sh-/), name: "kopi", cwd: s.project });
    const listed = await s.json("terminal_list", {});
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: opened.id, name: "kopi", cwd: s.project, alive: true });
    expect(Object.keys(listed[0]).sort()).toEqual(["alive", "cwd", "id", "lastOutputAt", "name"]);
    expect(await s.json("terminal_rename", { terminal: "KOPI", name: "teh" })).toEqual({ id: opened.id, name: "teh" });
    expect((await s.json("terminal_list", {}))[0].name).toBe("teh");
    expect((await s.run("terminal_rename", { terminal: "teh", name: "" })).error).toBe(true);
    expect(await s.json("terminal_read", { terminal: "teh", lines: 5 })).toMatchObject({ id: opened.id, name: "teh", alive: true, lines: 5 });
    const missing = await s.run("terminal_read", { terminal: "durian" });
    expect(missing).toMatchObject({ error: true });
    expect(missing.text).toContain("not found");
  });

  test("send types text and Enter, read returns plain text, and the owner's viewers get a notice naming the manager's call name", async () => {
    const s = setup();
    const { id } = await s.openReady();
    const events: ShellEvent[] = [];
    s.registry.subscribe(id, (e) => events.push(e));
    expect(await s.json("terminal_send", { terminal: id, text: "printf '\\033[31mred-%s\\033[0m\\n' ok" })).toMatchObject({ sent: true, id });
    await until(async () => (await typedOutput(s, id)).includes("red-ok"), "printf output");
    const read = await s.json("terminal_read", { terminal: id, lines: 400 });
    expect(read.text).not.toContain("\x1b");
    expect(read.lastOutputAt).toEqual(expect.any(String));
    expect(typedLines(events)[0]).toMatchObject({ kind: "agent-input", by: "beo", text: expect.stringContaining("printf") });
  });

  test("the notice carries only the first 40 characters; enter=false types without Enter; ctrl-c drops the half-typed line", async () => {
    const s = setup();
    const { id } = await s.openReady();
    const events: ShellEvent[] = [];
    s.registry.subscribe(id, (e) => events.push(e));
    await s.json("terminal_send", { terminal: id, text: `echo ${"x".repeat(80)}`, enter: false });
    expect(typedLines(events)[0]!.text).toHaveLength(40);
    await s.json("terminal_send", { terminal: id, key: "ctrl-c" });
    await s.json("terminal_send", { terminal: id, text: "echo back-$((20+22))" });
    await until(async () => (await typedOutput(s, id)).includes("back-42"), "prompt after ctrl-c");
    expect((await typedOutput(s, id)).split("\n")).not.toContain("x".repeat(80)); // the cancelled echo never ran
    expect((await s.run("terminal_send", { terminal: id, key: "f13" })).error).toBe(true);
    expect((await s.run("terminal_send", { terminal: id, key: "up" })).error).toBe(true);
    expect((await s.run("terminal_send", { terminal: id, text: "a", key: "tab" })).error).toBe(true);
    expect((await s.run("terminal_send", { terminal: id })).error).toBe(true);
  });

  test("a text the policy would refuse as a Bash command is not typed, and says why (ask and deny alike)", async () => {
    const s = setup(snapshotFor("ask", { main: { push: "deny" } }));
    const { id } = await s.openReady();
    const events: ShellEvent[] = [];
    s.registry.subscribe(id, (e) => events.push(e));
    const pushed = await s.run("terminal_send", { terminal: id, text: "git push origin main" });
    expect(pushed.error).toBe(true);
    expect(pushed.text).toContain("refused by your rules");
    expect(pushed.text).toContain("push");
    expect(pushed.text).toContain("Nothing was typed");
    const secret = await s.run("terminal_send", { terminal: id, text: "echo ok\ncat .env" }); // the second line asks the owner
    expect(secret.error).toBe(true);
    expect(secret.text).toContain("owner's yes");
    expect((await s.run("terminal_open", { command: "git push" })).error).toBe(true);
    expect(s.registry.list(s.project)).toHaveLength(1);
    await Bun.sleep(150);
    expect(typedLines(events)).toEqual([]);
    expect(await typedOutput(s, id)).not.toContain("push");
    expect((await s.run("terminal_send", { terminal: id, key: "enter" })).error).toBe(false); // an empty line is no command
  });

  test("control bytes in text are refused, so a rewritten line can't hide a command from the check", async () => {
    const s = setup(snapshotFor("ask", { main: { push: "deny" } }));
    const { id } = await s.openReady();
    for (const text of ["echo hi\rgit push origin main", "gitx\x7f push origin main", "echo x\x15git push", "\x1b[200~git push\x1b[201~"]) {
      const r = await s.run("terminal_send", { terminal: id, text });
      expect(r.error).toBe(true);
      expect(r.text).toContain("control characters");
    }
    await Bun.sleep(100);
    expect(await typedOutput(s, id)).not.toContain("hi");
  });

  test("a line typed in pieces is judged whole at Enter, by text or by key; ctrl-c forgets it", async () => {
    const s = setup(snapshotFor("ask", { main: { push: "deny" } }));
    const { id } = await s.openReady();
    expect((await s.run("terminal_send", { terminal: id, text: "git", enter: false })).error).toBe(false);
    expect((await s.run("terminal_send", { terminal: id, text: " push", enter: false })).error).toBe(false); // nothing complete yet
    const byKey = await s.run("terminal_send", { terminal: id, key: "enter" });
    expect(byKey.error).toBe(true);
    expect(byKey.text).toContain("refused by your rules");
    await s.json("terminal_send", { terminal: id, key: "ctrl-c" }); // a refused Enter leaves the line unsent, and it stays remembered
    await s.json("terminal_send", { terminal: id, text: "git pu", enter: false });
    const byText = await s.run("terminal_send", { terminal: id, text: "sh origin" });
    expect(byText.error).toBe(true);
    expect((await s.run("terminal_send", { terminal: id, key: "tab" })).error).toBe(true); // a pending line: completion would change it unseen
    await s.json("terminal_send", { terminal: id, key: "ctrl-c" });
    expect((await s.run("terminal_send", { terminal: id, text: "echo fine-$((1+1))" })).error).toBe(false);
    await until(async () => (await typedOutput(s, id)).includes("fine-2"), "output");
  });

  test("with protection off nothing is refused", async () => {
    const s = setup(null);
    const { id } = await s.openReady();
    expect((await s.run("terminal_send", { terminal: id, text: "echo free-$((1+1))" })).error).toBe(false);
    await until(async () => (await typedOutput(s, id)).includes("free-2"), "output");
  });

  test("the route itself checks every caller: no manager, an unknown one, another project's manager, a direct post", async () => {
    const s = setup(snapshotFor("ask", { main: { push: "deny" } }));
    const { id } = await s.openReady();
    const path = (as?: string, extra = "") => `/api/workspace/shells?${s.query}${as ? `&as=${as}` : ""}${extra}`;
    expect((await s.raw("GET", path(undefined, `&id=${id}`))).status).toBe(403); // reading output is for a named manager
    expect((await s.raw("POST", path("nobody-1"), { id, text: "echo a" })).status).toBe(404);
    const stranger = await s.raw("POST", path(STRANGER), { id, text: "echo a" });
    expect(stranger.status).toBe(403);
    expect(stranger.body.error).toContain("another project");
    expect((await s.raw("POST", path(MANAGER), { id, text: "git push" })).status).toBe(403); // a direct post is judged like the tool's
    expect((await s.raw("POST", path(MANAGER), { id, text: "echo hi\rgit push" })).status).toBe(400);
    const before = s.registry.list(s.project).length;
    expect((await s.raw("POST", path(undefined), { id, text: "echo a" })).status).toBe(201); // without `as` it is the page's create: a new shell, nothing typed
    expect(s.registry.list(s.project)).toHaveLength(before + 1);
    expect(await typedOutput(s, id)).not.toContain("echo a");
    const asStranger = await s.callOn(s.toolsFor(STRANGER), "terminal_list", {});
    expect(asStranger.error).toBe(true);
    expect(asStranger.text).toContain("another project");
  });

  test("an ended terminal refuses input; every call is audited with the manager, the terminal and the text, and a refusal is a deny", async () => {
    const s = setup(snapshotFor("ask", { main: { push: "deny" } }));
    const { id, name } = await s.openReady();
    await s.json("terminal_send", { terminal: id, text: "echo audited-$((1+1))" });
    await s.run("terminal_send", { terminal: id, text: "git push origin main" });
    await s.json("terminal_rename", { terminal: id, name: "tua" });
    await s.json("terminal_send", { terminal: "tua", text: "exit" });
    await until(async () => (await s.json("terminal_list", {}))[0].alive === false, "exit");
    const late = await s.run("terminal_send", { terminal: id, text: "echo late" });
    expect(late).toMatchObject({ error: true });
    expect(late.text).toContain("not running");
    const mine = auditLines().filter((l) => l.session_id === MANAGER);
    expect(mine.filter((l) => l.rule === "manager-change:terminal_open")).toHaveLength(1);
    expect(mine.filter((l) => l.rule === "manager-change:terminal_rename")).toHaveLength(1);
    const sends = mine.filter((l) => l.rule === "manager-change:terminal_send");
    expect(sends.map((l) => l.decision)).toEqual(["allow", "deny", "allow", "error"]);
    expect(sends[0]!.detail).toMatchObject({ target: `${name} (${id})`, command: expect.stringContaining("audited"), manager: MANAGER });
    expect(sends[1]!.detail!.command).toContain("git push");
  });

  test("a dashboard that is not running is a tool error naming it", async () => {
    const tools = terminalTools({ managerId: "m1" }, { api: () => { throw new Error("the dashboard is not running; start it with: claude-manager dashboard"); } });
    const r = (await handleMessage(tools, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "terminal_list", arguments: {} } })) as { result: { isError?: boolean; content: { text: string }[] } };
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0]!.text).toContain("dashboard is not running");
  });
});
