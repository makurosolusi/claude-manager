import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import type { Api } from "../src/control/control.types.ts";
import { PtyProcess, stripAnsi } from "../src/host/pty.process.ts";
import { handleMessage } from "../src/mcp/mcp.server.ts";
import { terminalTools } from "../src/mcp/mcp.terminal.ts";
import { policyAuditFilePath } from "../src/policy/policy.paths.ts";
import type { PolicySnapshot } from "../src/policy/policy.types.ts";
import { checkSuggestion, plainTail } from "../src/server/workspace.shells.agent.ts";
import { makeShellsModule } from "../src/server/workspace.shells.api.ts";
import { runEnv, viewText } from "../src/server/workspace.shells.run.ts";
import { createShellRegistry, SUGGESTIONS_MAX, SUGGESTION_TTL_MS, type ShellEvent } from "../src/server/workspace.shells.ts";
import { liveSuggestions } from "../src/web/components/workspace.suggestions.tsx";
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
const PEER = "mgr-peer-0002"; // another manager of the same project
const DENY_PUSH = () => snapshotFor("ask", { main: { push: "deny" } });

async function until(ok: () => Promise<boolean> | boolean, what: string, ms = 5000) {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(25);
  }
}

/** Real PTY shells (the owner's) and agent logs in a temp project, reached through the real route module. */
function setup(snapshot: PolicySnapshot | null = snapshotFor("ask"), waitMs = 5000) {
  const { db, cwd } = makeProject(ctx.home);
  const project = realpathSync(cwd);
  const other = makeProject(ctx.home, "elsewhere").cwd;
  const spawned: string[][] = [];
  const registry = createShellRegistry((cmd, o) => (spawned.push(cmd), PtyProcess.spawn(cmd, o)));
  const mod = makeShellsModule(registry, {
    lookup: async (id) => (id === MANAGER ? { cwd: project, callName: "beo" } : id === PEER ? { cwd: project, callName: "bee" } : id === STRANGER ? { cwd: other } : null),
    snapshot: () => snapshot,
    waitMs,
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
  /** The owner's own terminal (a real PTY shell no agent owns). */
  const ownerShell = async () => {
    const info = registry.start(project);
    await until(async () => (await text(info.id)).length > 0, "the first prompt"); // a shell closed while it starts up is slow to stop
    return info;
  };
  const s = { registry, project, spawned, raw, tool, json, text, ownerShell, toolsFor, callOn, query: `root=${encodeURIComponent(cwd)}` };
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
  test("a suggestion is one line of printable ASCII: no control, bidi, zero-width or other non-ASCII character", () => {
    expect(checkSuggestion(" npm test -- --grep 'a b' ")).toEqual({ ok: true, command: "npm test -- --grep 'a b'" });
    const bad = ["npm test\n", "npm test\r", "a\tb", "\x1b[A", "a\x9bb", "a‮b", "a⁦b", "a​b", "a﻿b", "café", "Ᵽx", "", "x".repeat(1001), 5];
    for (const b of bad) expect(checkSuggestion(b)).toMatchObject({ ok: false });
  });
  test("view text drops C1 controls (U+0080-U+009F) too, which a terminal reads as CSI and OSC", () => {
    expect(viewText("a\u009b2Jb\u009d0;title\u0007c\u0085d\u007fe")).toBe("a2Jb0;titlecde");
    expect(stripAnsi("x\u009by")).toBe("xy");
  });
  test("a run sees a fresh plain environment, and its output shows no escape sequence", () => {
    const env = runEnv({ PATH: "/usr/bin", HOME: "/h", ANTHROPIC_API_KEY: "secret", BASH_ENV: "/evil", LANG: "C" });
    expect(Object.keys(env).sort()).toEqual(["HOME", "LANG", "LC_ALL", "PATH", "TERM"]);
    expect(env.LANG).toMatch(/UTF-8$/);
    expect(viewText("a\x1b]52;c;AAAA\x07b\x1b[2Jc\x00d\x7f")).not.toMatch(/[\x00-\x08\x0b-\x1f]/);
  });
  test("suggestions expire", () => {
    expect(liveSuggestions([{ id: "a", by: "beo", command: "ls", at: 0, expiresAt: 100 }, { id: "b", by: "beo", command: "pwd", at: 0, expiresAt: 300 }], 200).map((x) => x.id)).toEqual(["b"]);
    expect(liveSuggestions(undefined, 0)).toEqual([]);
  });
});

describe("agent terminals", () => {
  test("open makes a read-only log tab owned by the manager; names go through checkName", async () => {
    const s = setup();
    const owners = await s.ownerShell();
    const opened = await s.json("terminal_open", { name: "kopi" });
    expect(opened.id).toMatch(/^sh-/);
    expect(opened).toMatchObject({ name: "kopi", cwd: s.project });
    expect((await s.tool("terminal_open", { name: owners.title.toUpperCase() })).text).toContain("already called"); // an owner's tab name
    expect((await s.tool("terminal_open", { name: "kopi" })).error).toBe(true);
    const listed = await s.json("terminal_list");
    expect(listed.map((i: { name: string; owner: string | null; yours: boolean }) => [i.name, i.owner, i.yours]).sort()).toEqual([[owners.title, null, false], ["kopi", "beo", true]].sort());
    const page = await s.raw("GET", `/api/workspace/shells?${s.query}`); // what the owner's terminal panel gets: the badge and the read-only kind
    const mineOnPage = (page.body as { items: { id: string; owner?: unknown; kind?: string }[] }).items.find((i) => i.id === opened.id)!;
    expect(mineOnPage).toMatchObject({ owner: { managerId: MANAGER, name: "beo" }, kind: "log" });
    expect(s.registry.write(opened.id, Buffer.from("echo typed\r"))).toBe(false); // nothing the owner types there reaches a process
    expect(await s.json("terminal_rename", { terminal: "KOPI", name: "teh" })).toEqual({ id: opened.id, name: "teh" });
    expect((await s.tool("terminal_rename", { terminal: owners.id, name: "mine" })).text).toContain("only the owner renames");
    expect(s.spawned).toHaveLength(1); // only the owner's shell is a PTY
  });

  test("a run is a process of its own: no PTY, the output streams into the agent's tab with a header and the exit code", async () => {
    const s = setup();
    const events: ShellEvent[] = [];
    const ran = await s.json("terminal_run", { command: "printf 'red-%s\\n' ok; echo oops >&2; exit 3" });
    expect(ran).toMatchObject({ running: false, exitCode: 3, timedOut: false });
    expect(ran.output).toContain("red-ok");
    expect(ran.output).toContain("oops");
    expect(s.spawned).toEqual([]); // no PTY was started: the run is a plain process, and nothing was typed anywhere
    const log = s.registry.list(s.project)[0]!;
    expect(log).toMatchObject({ kind: "log", owner: { managerId: MANAGER, name: "beo" } });
    s.registry.subscribe(log.id, (e) => events.push(e));
    const view = await s.text(log.id);
    expect(view).toContain("$ printf 'red-%s");
    expect(view).toContain("red-ok");
    expect(view).toContain("[exit 3]");
    expect(view).not.toContain("\x1b");
    expect((await s.json("terminal_run", { command: "echo again-$((20+22))" })).output).toContain("again-42");
    expect(s.registry.list(s.project)).toHaveLength(1); // the same terminal, not a second one
    expect(seen(events).map((h) => [h.by, h.verb])).toEqual([["beo", "ran"]]);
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
    const open = await s.json("terminal_run", { terminal: own.id, command: 'echo "unterminated' }); // an open quote is bash's syntax error, in its own process
    expect(open.exitCode).not.toBe(0);
    expect(open.output).toMatch(/EOF|unexpected/i);
    const multi = await s.json("terminal_run", { terminal: own.id, command: "echo after-$((1+1))\nprintf '%s\\n' \"it's fine\"" });
    expect(multi.output).toContain("after-2");
    expect(multi.output).toContain("it's fine");
  });

  test("nothing carries over from one run to the next: a fresh bash each time", async () => {
    const s = setup();
    const own = await s.json("terminal_open");
    await s.json("terminal_run", { terminal: own.id, command: "export FOO=bar; cd /tmp; git() { echo hijacked; }; alias ls=pwd; set -e" });
    const next = await s.json("terminal_run", { terminal: own.id, command: 'echo "[${FOO:-unset}] $(pwd)"; type git; false; echo still-here' });
    expect(next.output).toContain(`[unset] ${s.project}`);
    expect(next.output).not.toContain("hijacked");
    expect(next.output).toContain("still-here");
  });

  test("a timeout ends the command and its children; non-UTF-8 and escape bytes are harmless; output is capped", async () => {
    const s = setup();
    const t0 = Date.now();
    const slow = await s.json("terminal_run", { command: "sleep 30 & sleep 30", timeoutSec: 1 });
    expect(slow).toMatchObject({ timedOut: true, running: false });
    expect(Date.now() - t0).toBeLessThan(8000);
    expect((await s.json("terminal_read", { terminal: slow.id, lines: 50 })).text).toContain("timed out"); // read now: the 400 KB run below pushes it out of the scrollback
    const bytes = await s.json("terminal_run", { command: "printf '\\xff\\xfe\\x80ok\\n\\033]52;c;AAAA\\007x\\033[2J\\n'" });
    expect(bytes.exitCode).toBe(0);
    expect(bytes.output).toContain("ok");
    expect(bytes.output).not.toContain("\x1b");
    const bg = await s.json("terminal_run", { command: "(sleep 30 &); echo started" }); // a background child must not hold the call
    expect(bg).toMatchObject({ exitCode: 0, running: false });
    const big = await s.json("terminal_run", { command: "head -c 400000 /dev/zero | tr '\\0' 'x'; echo END" });
    expect(big).toMatchObject({ truncated: true });
    expect(big.output).toContain("END");
    expect((await s.tool("terminal_run", { command: "echo a", timeoutSec: 601 })).error).toBe(true);
  });

  test("a long command answers running, blocks a second run, and ctrl-c ends it", async () => {
    const s = setup(snapshotFor("ask"), 300);
    const first = await s.json("terminal_run", { command: "echo begun; sleep 30" });
    expect(first).toMatchObject({ running: true });
    const busy = await s.tool("terminal_run", { terminal: first.id, command: "echo second" });
    expect(busy.error).toBe(true);
    expect(busy.text).toContain("still running");
    expect(await s.json("terminal_interrupt", { terminal: first.id })).toMatchObject({ sent: true });
    await until(async () => (await s.text(first.id)).includes("stopped by SIGTERM"), "the stop");
    expect((await s.json("terminal_run", { terminal: first.id, command: "echo next-$((1+1))" })).output).toContain("next-2");
    expect((await s.tool("terminal_interrupt", { terminal: first.id })).text).toContain("nothing is running");
  });

  test("with protection off nothing is refused", async () => {
    const s = setup(snapshotFor("off"));
    expect((await s.json("terminal_run", { command: "echo free-$((1+1))" })).output).toContain("free-2");
  });

  test("with no policy snapshot loaded the built-in baseline decides: owner-only commands refused, others run", async () => {
    const s = setup(null);
    const owner = await s.tool("terminal_run", { command: "claude-manager telegram status" });
    expect(owner.error).toBe(true);
    expect(owner.text).toContain("this is the owner's alone");
    expect(s.registry.list(s.project)).toEqual([]); // refused before a terminal was opened
    expect((await s.json("terminal_run", { command: "echo free-$((1+1))" })).output).toContain("free-2");
  });
});

describe("what a run may do to the owner's view, and how many an agent may have", () => {
  const alive = (pid: number) => {
    try {
      process.kill(-pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  test("a command with control characters is refused; the header and the output show none; tabs and line breaks are fine", async () => {
    const s = setup();
    for (const command of ["rm -rf x\x1b[2K\r$ ls", "echo a\rb", "echo \x9b2J", "echo \x1b]0;x\x07", "echo \x7f"]) {
      const r = await s.tool("terminal_run", { command });
      expect(r.error).toBe(true);
      expect(r.text).toContain("no control characters");
    }
    expect(s.registry.list(s.project)).toEqual([]); // refused before a terminal was opened
    const ok = await s.json("terminal_run", { command: "echo\ttabbed-$((1+1))\necho second" });
    expect(ok.output).toContain("tabbed-2");
    const view = await s.text(ok.id);
    expect(view).toContain("$ echo");
    expect(view).toContain("> echo second");
    const c1 = await s.json("terminal_run", { command: "printf 'x\\xc2\\x9b2Jy\\xc2\\x9d0;t\\n'" }); // UTF-8 C1 CSI and OSC
    expect(c1.output).toBe("x2Jy0;t\n");
    expect(await s.text(ok.id)).not.toMatch(/[\u0080-\u009f\x1b]/);
  });

  test("closing a terminal or stopAll ends a running command, one that ignores SIGTERM and its children included", async () => {
    const s = setup(snapshotFor("ask"), 300);
    const started = await s.json("terminal_run", { command: "echo pid-$$; trap '' TERM; (sleep 60 &); sleep 60" });
    expect(started.running).toBe(true);
    await until(async () => /pid-\d+/.test(await s.text(started.id)), "the pid");
    const pid = Number(/pid-(\d+)/.exec(await s.text(started.id))![1]);
    expect(alive(pid)).toBe(true);
    await s.registry.stopAll();
    await until(() => !alive(pid), "the group to end");
    expect(s.registry.list(s.project)).toEqual([]);
  });

  test("a manager may stop only its own runs", async () => {
    const s = setup(snapshotFor("ask"), 300);
    const mineRun = await s.json("terminal_run", { command: "sleep 30" });
    expect(mineRun.running).toBe(true);
    const peer = s.toolsFor(PEER);
    const denied = await s.callOn(peer, "terminal_interrupt", { terminal: mineRun.id });
    expect(denied.error).toBe(true);
    expect(denied.text).toContain("another agent's terminal");
    expect(auditLines().some((l) => l.rule === "manager-change:terminal_interrupt" && l.decision === "deny" && l.session_id === PEER)).toBe(true);
    expect(await s.json("terminal_interrupt", { terminal: mineRun.id })).toMatchObject({ sent: true }); // the owner of the log may
  });

  test("a manager has at most four terminals open and two commands running", async () => {
    const s = setup(snapshotFor("ask"), 300);
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push((await s.json("terminal_open")).id);
    const fifth = await s.tool("terminal_open");
    expect(fifth.error).toBe(true);
    expect(fifth.text).toContain("already have 4 terminals");
    expect((await s.callOn(s.toolsFor(PEER), "terminal_open", {})).error).toBe(false); // the cap is per manager
    for (const id of ids.slice(0, 2)) expect(await s.json("terminal_run", { terminal: id, command: "sleep 30" })).toMatchObject({ running: true });
    const third = await s.tool("terminal_run", { terminal: ids[2], command: "echo no" });
    expect(third.error).toBe(true);
    expect(third.text).toContain("already have 2 commands running");
    expect(await s.text(ids[2]!)).not.toContain("echo no"); // nothing was run or written
    await s.json("terminal_interrupt", { terminal: ids[0] });
    await until(async () => !(await s.tool("terminal_run", { terminal: ids[2], command: "echo yes" })).error, "a free slot");
  });
});

describe("the owner's terminals", () => {
  test("an agent reads (secrets masked), suggests as a chip and presses ctrl-c there, and types nothing else", async () => {
    const s = setup();
    const owners = await s.ownerShell();
    s.registry.write(owners.id, Buffer.from("printf 'ANTHROPIC_API_KEY=sk-ant-api03-%s\\n' AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA\r"));
    await until(() => s.registry.snapshot(owners.id) !== null && plainTail(s.registry.snapshot(owners.id)!.data, 20).includes("api03-AAAA"), "the owner's output");
    const seenByAgent = await s.text(owners.id);
    expect(seenByAgent).not.toContain("AAAAAAAAAAAAAAAAAAAAAAAA");
    const run = await s.tool("terminal_run", { terminal: owners.id, command: "echo intruder-$((1+1))" });
    expect(run.error).toBe(true);
    expect(run.text).toContain("not a terminal you opened");
    for (const body of [{ id: owners.id, text: "echo free" }, ...["enter", "esc", "tab", "up"].map((key) => ({ id: owners.id, key }))]) {
      expect((await s.raw("POST", `/api/workspace/shells?${s.query}&as=${MANAGER}`, body)).status).toBe(400);
    }
    const before = s.registry.snapshot(owners.id)!.data.byteLength;
    const events: ShellEvent[] = [];
    s.registry.subscribe(owners.id, (e) => events.push(e));
    expect(await s.json("terminal_suggest", { terminal: owners.id, command: "echo SUGG-$((1+1))" })).toMatchObject({ suggested: true });
    await Bun.sleep(400);
    expect(s.registry.snapshot(owners.id)!.data.byteLength).toBe(before); // not one byte reached the PTY
    expect(s.registry.list(s.project).find((i) => i.id === owners.id)!.suggestions).toMatchObject([{ by: "beo", command: "echo SUGG-$((1+1))" }]);
    expect(seen(events)).toEqual([{ kind: "agent-input", by: "beo", verb: "suggests", text: "echo SUGG-$((1+1))" }]);
    for (const bad of ["echo a\n", "echo a\r", "echo a\x1b[A"]) expect((await s.tool("terminal_suggest", { terminal: owners.id, command: bad })).error).toBe(true);
    const log = await s.json("terminal_open");
    expect((await s.tool("terminal_suggest", { terminal: log.id, command: "ls" })).text).toContain("output log");
    expect(await s.json("terminal_interrupt", { terminal: owners.id })).toMatchObject({ sent: true });
  });

  test("suggestions: the latest three, replaced when repeated, expired after 30 minutes, dismissed by the owner's page", async () => {
    const s = setup();
    const owners = await s.ownerShell();
    const at = Date.now() - SUGGESTION_TTL_MS - 1000;
    s.registry.suggest(owners.id, "beo", "old", at);
    for (const c of ["a", "b", "c", "d", "c"]) s.registry.suggest(owners.id, "beo", c);
    const items = () => s.registry.list(s.project).find((i) => i.id === owners.id)!.suggestions!;
    expect(items().map((x) => x.command)).toEqual(["b", "d", "c"]);
    expect(items()).toHaveLength(SUGGESTIONS_MAX);
    const path = `/api/workspace/shells?${s.query}&id=${owners.id}`;
    expect((await s.raw("PATCH", path, { dismiss: items()[0]!.id })).status).toBe(200); // the owner's page (no `as`)
    expect(items().map((x) => x.command)).toEqual(["d", "c"]);
    expect((await s.raw("PATCH", path, { dismiss: "nope" })).status).toBe(404);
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
    expect((await s.raw("POST", path(undefined), { id: own.id, run: "echo a" })).status).toBe(201); // without `as` it is the page's create: a new PTY shell, nothing run
    expect(s.registry.list(s.project)).toHaveLength(before + 1);
    expect((await s.callOn(s.toolsFor(STRANGER), "terminal_list", {})).text).toContain("another project");
  });

  test("every call is audited with the manager, the terminal and the text, reads included; a refusal is a deny", async () => {
    const s = setup(DENY_PUSH());
    const owners = await s.ownerShell();
    const own = await s.json("terminal_run", { command: "echo audited-$((1+1))" });
    await s.tool("terminal_run", { terminal: own.id, command: "git push origin main" });
    await s.tool("terminal_run", { terminal: owners.id, command: "echo nope" });
    await s.json("terminal_suggest", { terminal: owners.id, command: "ls" });
    await s.json("terminal_read", { terminal: own.id, lines: 7 });
    const mine = auditLines().filter((l) => l.session_id === MANAGER).filter((l) => l.rule !== "manager-change:terminal_read" || l.detail?.command === "lines=7");
    expect(mine.map((l) => [l.rule.replace("manager-change:", ""), l.decision])).toEqual([
      ["terminal_open", "allow"], ["terminal_run", "allow"], ["terminal_run", "deny"], ["terminal_run", "deny"], ["terminal_suggest", "allow"], ["terminal_read", "allow"],
    ]);
    expect(mine[1]!.detail).toMatchObject({ target: `${own.name} (${own.id})`, command: expect.stringContaining("audited"), manager: MANAGER });
    expect(mine[2]!.detail!.command).toContain("git push");
    expect(mine[4]!.detail!.target).toBe(`${owners.title} (${owners.id})`);
  });

  test("a dashboard that is not running is a tool error naming it", async () => {
    const tools = terminalTools({ managerId: "m1" }, { api: () => { throw new Error("the dashboard is not running; start it with: claude-manager dashboard"); } });
    const r = (await handleMessage(tools, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "terminal_list", arguments: {} } })) as { result: { isError?: boolean; content: { text: string }[] } };
    expect(r.result.isError).toBe(true);
    expect(r.result.content[0]!.text).toContain("dashboard is not running");
  });
});
