import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { hostPidPath, hostStatePath } from "../src/host/host.paths.ts";
import { classifyProcesses, type ClassifyCtx } from "../src/machine/process.classify.ts";
import { scanContext, scanProcesses } from "../src/machine/process.context.ts";
import { listPsRows, MAX_COMMAND_CHARS, parsePsRows, psArgv, type PsOutput } from "../src/machine/process.scan.ts";
import { KILLABLE, type ProcClass } from "../src/server/machine.types.ts";
import { useTempHome } from "./test.home.ts";

// test-only fixtures: `ps -axo pid=,ppid=,uid=,etime=,rss=,pcpu=,stat=,tty=,command=` (macOS) and `ps -eo …` (Linux).
const A = "aaaaaaaa-1111-4111-8111-000000000001"; // live chat manager, pid 301
const B = "bbbbbbbb-2222-4222-8222-000000000002"; // live terminal manager, pid 310
const C = "cccccccc-3333-4333-8333-000000000003"; // exited manager whose claude was left behind
const D = "dddddddd-4444-4444-8444-000000000004"; // exited manager, id far past 300 chars of argv
const REPO = "/work/claude-manager";
const LIVE = "/Users/me/.claude-manager/bin/claude-manager";
const CODE = "/Applications/Visual Studio Code.app/Contents/Frameworks/Code Helper (Plugin).app/Contents/MacOS/Code Helper (Plugin)";
const MAC = `
    1     0     0 12-03:04:05   9000   0.1 Ss   ??       /sbin/launchd
  100    99   501       05:00  50000   0.0 Ss   ttys001  -zsh
  200   100   501       00:10 120000   0.5 S+   ttys001  bun src/cli.ts dashboard --port 5757
  300     1   501    02:00:00  60000   0.0 Ss   ??       ${LIVE} host serve
  301   300   501       30:00 400000   1.0 S    ??       claude --session-id ${A} --output-format stream-json
  302   301   501       30:00  30000   0.0 S    ??       ${LIVE} mcp serve --manager ${A}
  303   301   501       01:00  10000   0.0 S    ??       /bin/bash -c bun test
  310   300   501       10:00 300000   0.5 Ss+  ttys009  /Users/me/.local/share/claude/versions/2.1.0 --resume ${B}
  400     1   501  1-00:00:00  50000   0.0 S    ??       /Users/me/.bun/bin/claude-manager host serve
  500   100   501       10:00 410000   1.0 S+   ttys001  claude
  510   520   501       10:00 420000   1.0 S    ??       /Users/me/.local/share/claude/versions/2.1.0
  520     1   501     1:00:00  90000   0.0 S    ??       ${CODE} --type=extensionHost
  600     1   501    03:00:00 200000   0.0 S    ??       claude --resume ${C} --permission-mode default
  601     1   501    03:00:00  30000   0.0 S    ??       ${LIVE} mcp serve --manager ${C}
  700     1   501    05:00:00 100000   0.0 S    ??       claude -p nightly-report --secret-flag xyz
  800     1   501       45:00 300000   2.0 S    ??       /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless=new --remote-debugging-port=9222 --user-data-dir=/tmp/qa
  900     1   501       01:00  40000   0.0 S    ??       bun --hot ${REPO}/src/server.ts
  910     1   501       01:00  40000   0.0 S    ??       /Users/me/.bun/bin/claude-manager dashboard --port 5800
  911   100   501       01:00  40000   0.0 S+   ttys001  bun src/cli.ts dashboard
  950   500   501       00:00      0   0.0 Z    ??       <defunct>
  960   100   501       01:00   1000   0.0 S+   ttys001  vim notes.md
  970     1     0       01:00   1000   0.0 S    ??       claude --resume ${C}
`;
const LINUX = `
    1     0     0 10-00:00:01  4000  0.0 Ss   ?      /sbin/init
 1500     1  1000 10-00:00:00  9000  0.0 Ss   ?      /lib/systemd/systemd --user
 1600  1500  1000    02:00:00 200000 0.0 Sl   ?      claude -p cron-job
 1700  1690  1000       10:00 200000 0.0 Sl+  pts/0  claude
 1710  1690  1000       10:00 200000 0.0 Sl   ?      node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js
 1800  1700  1000       00:01      0 0.0 Z    ?      [claude] <defunct>
 1900     1  1000       31:00 250000 0.1 Sl   ?      /usr/bin/chromium --headless --remote-debugging-port=9333 about:blank
 2000     1  1000       20:00 200000 0.0 Sl   ?      claude ${"--add-dir /very/long/path ".repeat(20)}--resume ${D}
`;
const NOW = Date.parse("2026-11-29T12:00:00.000Z");
const CTX: ClassifyCtx = {
  selfPid: 200, selfPpid: 100, hostPid: 300, liveBin: LIVE, now: NOW, roots: [REPO],
  records: [{ id: A, pid: 301, status: "working" }, { id: B, pid: 310, status: "waiting" }, { id: C, pid: 600, status: "exited" }, { id: D, pid: null, status: "exited" }],
  dashboards: [{ pid: 911, port: 5801 }],
};
const mac = (ctx = CTX) => classifyProcesses(parsePsRows(MAC, 501), ctx);
const linux = (ctx = CTX) => classifyProcesses(parsePsRows(LINUX, 1000), ctx);
const clsOf = (rows: ReturnType<typeof mac>) => Object.fromEntries(rows.map((r) => [r.pid, r.cls]));

describe("ps rows", () => {
  test("argv uses -axo on darwin and -eo on linux with the nine columns", () => {
    expect(psArgv("darwin")).toEqual(["ps", "-axo", "pid=,ppid=,uid=,etime=,rss=,pcpu=,stat=,tty=,command="]);
    expect(psArgv("linux")[1]).toBe("-eo");
  });
  test("parses ?? and ? ttys, stat, defunct rows, and drops other uids", () => {
    const m = parsePsRows(MAC, 501);
    expect(m.some((r) => r.uid !== 501)).toBe(false);
    expect(m.find((r) => r.pid === 300)).toMatchObject({ ppid: 1, uid: 501, ageSec: 7200, stat: "Ss", tty: "??" });
    expect(m.find((r) => r.pid === 950)).toMatchObject({ stat: "Z", command: "<defunct>" });
    const l = parsePsRows(LINUX, 1000);
    expect(l.find((r) => r.pid === 1800)).toMatchObject({ stat: "Z", tty: "?", command: "[claude] <defunct>" });
    expect(l.find((r) => r.pid === 1700)!.tty).toBe("pts/0");
    expect(parsePsRows(MAC, null).some((r) => r.pid === 970)).toBe(true);
  });
  test("keeps the command up to 4096 chars internally", () => {
    const row = parsePsRows(`5 1 501 00:01 10 0.0 S ?? bun ${"a".repeat(5000)}`, 501)[0]!;
    expect(row.command).toHaveLength(4096);
    expect(parsePsRows(LINUX, 1000).find((r) => r.pid === 2000)!.command.length).toBeGreaterThan(MAX_COMMAND_CHARS);
  });
  test("listPsRows runs the injected ps, filters the uid and reports failures without throwing", async () => {
    const ok = async (argv: string[]): Promise<PsOutput> => ({ code: 0, out: argv[1] === "-eo" ? LINUX : MAC, err: "", signal: null });
    expect((await listPsRows({ platform: "linux", uid: 1000, run: ok })).rows).toHaveLength(7);
    expect((await listPsRows({ platform: "win32", run: ok })).supported).toBe(false);
    const bad = await listPsRows({ platform: "darwin", uid: 501, run: async () => ({ code: 1, out: "", err: "boom", signal: null }) });
    expect(bad.error).toContain("exit 1: boom");
    const thrown = await listPsRows({ platform: "darwin", uid: 501, run: async () => { throw new Error("ENOENT ps"); } });
    expect(thrown.error).toContain("could not run ps (ENOENT ps)");
  });
});

describe("classifyProcesses (macOS)", () => {
  test("a fixture per class", () => {
    expect(clsOf(mac())).toEqual({
      100: "self", 200: "self", 300: "host", 301: "manager", 302: "mcp", 303: "manager-child", 310: "manager", 400: "host-stray",
      500: "interactive", 510: "interactive", 600: "manager-leftover", 601: "mcp-orphan", 700: "claude-detached",
      800: "chrome-headless", 900: "bun-orphan", 910: "dashboard-leftover", 911: "dashboard", 950: "zombie",
    });
  });
  test("a recorded dashboard detached under init is running, not a leftover", () => {
    const rows = mac({ ...CTX, dashboards: [{ pid: 910, port: 5800 }] });
    expect(rows.find((r) => r.pid === 910)).toMatchObject({ cls: "dashboard", killable: false, why: "a running dashboard on record; stop it where it was started" });
  });
  test("a terminal manager with a tty is manager, not interactive", () => {
    expect(mac().find((r) => r.pid === 310)).toMatchObject({ cls: "manager", tty: true, managerId: B, killable: false });
  });
  test("an IDE parent gives interactive", () => {
    expect(mac().find((r) => r.pid === 510)).toMatchObject({ cls: "interactive", tty: false, killable: false });
  });
  test("a zombie is never killable and names the parent that must reap it", () => {
    expect(mac().find((r) => r.pid === 950)).toMatchObject({ cls: "zombie", killable: false, why: "already exited; its parent pid 500 must reap it" });
  });
  test("killable is exactly the KILLABLE set in these fixtures, and never outside it", () => {
    for (const r of [...mac(), ...linux()]) expect(r.killable).toBe(KILLABLE.includes(r.cls));
  });
  test("manager ids, labels and startedAt; labels carry no raw args", () => {
    const rows = mac();
    expect(rows.find((r) => r.pid === 301)).toMatchObject({ managerId: A, label: "claude · manager aaaaaaaa" });
    expect(rows.find((r) => r.pid === 303)).toMatchObject({ managerId: A, label: "bash" });
    expect(rows.find((r) => r.pid === 600)).toMatchObject({ managerId: C, killable: true });
    expect(rows.find((r) => r.pid === 911)!.label).toBe("claude-manager dashboard :5801");
    expect(rows.find((r) => r.pid === 300)!.startedAt).toBe("2026-11-29T10:00:00.000Z");
    const json = JSON.stringify(rows);
    for (const raw of ["nightly", "secret-flag", "user-data-dir", "/Users/me", "--resume", "notes.md"]) expect(json).not.toContain(raw);
  });
  test("unrelated processes are left out and the biggest comes first", () => {
    const rows = mac();
    expect(rows.some((r) => r.pid === 960)).toBe(false);
    expect(rows[0]!.pid).toBe(510);
  });
  test("the owner resuming a manager session in a terminal is interactive, not a leftover", () => {
    const text = ` 100 99 501 05:00 1 0.0 Ss ttys001 -zsh\n 501 100 501 01:00 1 0.0 S ?? claude --resume ${C}\n 502 100 501 01:00 1 0.0 S+ ttys001 claude --resume ${C}`;
    const rows = classifyProcesses(parsePsRows(text, 501), { ...CTX, selfPid: 9999, selfPpid: 9998 });
    expect(clsOf(rows)).toEqual({ 501: "interactive", 502: "interactive" });
  });
  test("an exited record's pid reused by the owner's claude is interactive", () => {
    const text = ` 100 99 501 05:00 1 0.0 Ss ttys001 -zsh\n 600 100 501 01:00 1 0.0 S+ ttys001 claude`;
    expect(clsOf(classifyProcesses(parsePsRows(text, 501), { ...CTX, selfPid: 9999, selfPpid: 9998 }))).toEqual({ 600: "interactive" });
  });
  test("a stale host.pid naming a reused pid is not the host and gives its children no manager status", () => {
    const text = ` 300 99 501 05:00 1 0.0 Ss ttys001 -zsh\n 501 300 501 01:00 1 0.0 S+ ttys001 claude`;
    const rows = classifyProcesses(parsePsRows(text, 501), { ...CTX, selfPid: 9999, selfPpid: 9998 });
    expect(clsOf(rows)).toEqual({ 501: "interactive" });
  });
  test("host down: a live record's claude stays manager; one whose record exited is a leftover", () => {
    const text = ` 301 1 501 01:00 1 0.0 S ?? claude --session-id ${A}\n 302 1 501 01:00 1 0.0 S ?? claude --session-id ${C}`;
    const rows = classifyProcesses(parsePsRows(text, 501), { ...CTX, hostPid: null });
    expect(clsOf(rows)).toEqual({ 301: "manager", 302: "manager-leftover" });
  });
  test("a renamed live binary still matches host serve", () => {
    const text = ` 300 1 501 01:00 1 0.0 S ?? /opt/cm/cmgr host serve\n 301 300 501 01:00 1 0.0 S ?? claude`;
    const rows = classifyProcesses(parsePsRows(text, 501), { ...CTX, liveBin: "/opt/cm/cmgr" });
    expect(clsOf(rows)).toEqual({ 300: "host", 301: "manager" });
  });
});

describe("host-stray and headless Chrome are killable only when nothing still uses them", () => {
  const one = (text: string, ctx: Partial<ClassifyCtx> = {}) => classifyProcesses(parsePsRows(text, 501), { ...CTX, selfPid: 9999, selfPpid: 9998, ...ctx });
  const row = (rows: ReturnType<typeof one>, pid: number) => rows.find((r) => r.pid === pid)!;
  const HOST = ` 300 1 501 02:00:00 1 0.0 Ss ?? ${LIVE} host serve`;
  const STRAY = `${HOST}\n 400 1 501 1-00:00:00 1 0.0 S ?? ${LIVE} host serve`;
  const CHROME = "/usr/bin/chromium --headless --remote-debugging-port=9333 about:blank";

  test("init parent, no children, host.pid names a live host serve: killable", () => {
    expect(row(one(STRAY), 400)).toMatchObject({ cls: "host-stray", killable: true });
  });
  test("host.pid missing (readPid null): never killable", () => {
    expect(row(one(STRAY, { hostPid: null }), 400)).toMatchObject({ cls: "host-stray", killable: false, why: expect.stringContaining("host.pid is missing") });
  });
  test("stale host.pid with a real idle host (init parent, no children): not killable", () => {
    const rows = one(STRAY, { hostPid: 12345 });
    expect(row(rows, 400)).toMatchObject({ cls: "host-stray", killable: false, why: expect.stringContaining("stale") });
    expect(row(rows, 300)).toMatchObject({ cls: "host-stray", killable: false });
  });
  test("host.pid naming a pid that doesn't run host serve: no stray is killable", () => {
    const rows = one(`${STRAY}\n 500 1 501 01:00 1 0.0 S ?? /usr/bin/python3 x.py`, { hostPid: 500 });
    expect(row(rows, 400)).toMatchObject({ cls: "host-stray", killable: false });
  });
  test("a stray with live children (the real host, or another home's): not killable", () => {
    const rows = one(`${STRAY}\n 401 400 501 01:00 1 0.0 S ?? claude --session-id ${A}`);
    expect(row(rows, 400)).toMatchObject({ cls: "host-stray", killable: false, why: expect.stringContaining("running children") });
  });
  test("a zombie child doesn't count as live", () => {
    expect(row(one(`${STRAY}\n 401 400 501 00:01 0 0.0 Z ?? <defunct>`), 400).killable).toBe(true);
  });
  test("a live non-init parent: not killable", () => {
    const rows = one(` 100 99 501 05:00 1 0.0 Ss ttys001 -zsh\n 400 100 501 01:00 1 0.0 S+ ttys001 ${LIVE} host serve`);
    expect(row(rows, 400)).toMatchObject({ cls: "host-stray", killable: false });
  });
  test("an old headless Chrome under a manager is a manager-child", () => {
    const rows = one(`${MAC.split("\n").filter((l) => /^\s+(1|300|301) /.test(l)).join("\n")}\n 800 301 501 45:00 1 0.0 S ?? ${CHROME}`);
    expect(row(rows, 800)).toMatchObject({ cls: "manager-child", killable: false, managerId: A });
  });
  test("an old headless Chrome under the owner's live process (a Playwright run) is not killable", () => {
    const rows = one(` 100 99 501 05:00 1 0.0 Ss ttys001 -zsh\n 120 100 501 45:00 1 0.0 S+ ttys001 node playwright test\n 800 120 501 45:00 1 0.0 S ?? ${CHROME}`);
    expect(row(rows, 800)).toMatchObject({ cls: "chrome-headless", killable: false, why: expect.stringContaining("parent still runs") });
  });
  test("a headless Chrome whose parent is init is killable", () => {
    expect(row(one(` 800 1 501 01:00 1 0.0 S ?? ${CHROME}`), 800).killable).toBe(true);
  });
  test("a headless Chrome whose parent can't be seen (another user's, or just exited) is not killable", () => {
    expect(row(one(` 800 777 501 01:00 1 0.0 S ?? ${CHROME}`), 800)).toMatchObject({ cls: "chrome-headless", killable: false, why: expect.stringContaining("can't be seen") });
  });
});

describe("classifyProcesses (Linux)", () => {
  test("a fixture per class", () => {
    expect(clsOf(linux())).toEqual({ 1600: "claude-detached", 1700: "interactive", 1710: "interactive", 1800: "zombie", 1900: "chrome-headless", 2000: "manager-leftover" });
  });
  test("a Linux subreaper gives claude-detached", () => {
    expect(linux().find((r) => r.pid === 1600)).toMatchObject({ cls: "claude-detached", killable: true });
    expect(linux().find((r) => r.pid === 1600)!.why).toContain("If it's a scheduled job of yours, don't stop it.");
  });
  test("a parent we can't see (another user's) is treated as the owner's", () => {
    expect(linux().find((r) => r.pid === 1710)).toMatchObject({ cls: "interactive", killable: false });
  });
  test("[claude] <defunct> is a zombie", () => {
    expect(linux().find((r) => r.pid === 1800)).toMatchObject({ cls: "zombie", label: "claude (exited)", killable: false });
  });
  test("a truncated command still matches the record id", () => {
    expect(linux().find((r) => r.pid === 2000)).toMatchObject({ cls: "manager-leftover", managerId: D });
  });
});

describe("scanProcesses", () => {
  useTempHome();
  const rows = async () => parsePsRows(MAC, 501);
  test("classifies injected rows with an injected ctx", async () => {
    expect(clsOf(await scanProcesses({ rows, ctx: () => CTX }))[301]).toBe("manager");
  });
  test("the default ctx works with the host down and a broken state.json, which is left in place", async () => {
    mkdirSync(dirname(hostStatePath()), { recursive: true });
    writeFileSync(hostStatePath(), "{broken");
    writeFileSync(hostPidPath(), "300\n");
    const ctx = scanContext(NOW);
    expect(ctx).toMatchObject({ hostPid: 300, records: [], dashboards: [], selfPid: process.pid });
    expect(existsSync(hostStatePath())).toBe(true);
    expect(readdirSync(dirname(hostStatePath())).some((n) => n.includes("corrupt"))).toBe(false);
  });
  test("a ps failure throws with context", async () => {
    await expect(scanProcesses({ rows: async () => { throw new Error("process scan: ps failed, exit 1"); }, ctx: () => CTX })).rejects.toThrow("ps failed");
  });
  test("every class is covered by the fixtures", () => {
    const seen = new Set<ProcClass>([...mac(), ...linux()].map((r) => r.cls));
    expect(seen.size).toBe(15);
  });
});
