import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readSessions } from "../src/browser/browser.registry.ts";
import { seenDir } from "../src/browser/browser.paths.ts";
import { detectSeen, freshSeen, readSeen, SEEN_FRESH_MS, stopSeen, syncSeen, type SeenHit, type StopDeps } from "../src/browser/browser.seen.ts";
import { readSeenNotes, writeSeenNote } from "../src/browser/browser.seen.note.ts";
import { openSession } from "../src/browser/browser.session.ts";
import type { ProcInfo } from "../src/machine/process.scan.ts";
import { start, type PageServer } from "./browser/page.server";
import { caller, makeRig, type Rig } from "./browser/session.deps";

// Browsers we did not start, from fake `ps` rows only: nothing here lists or signals a real process.

let rig: Rig;
beforeEach(() => void (rig = makeRig()));
afterEach(() => rig.stop());

const row = (pid: number, ppid: number, command: string, ageSec = 10): ProcInfo => ({ pid, ppid, ageSec, rssKb: 1, cpu: 0, command });
const CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const NOW = 1_800_000_000_000;

describe("detectSeen", () => {
  const rows = [
    row(1, 0, "/sbin/launchd"),
    row(100, 1, "/usr/local/bin/claude --resume"),
    row(101, 100, "/bin/zsh -c bunx playwright test"),
    row(102, 101, `${CHROME} --remote-debugging-pipe --user-data-dir=/tmp/pw-1`),
    row(103, 102, `${CHROME} Helper --type=renderer --remote-debugging-pipe`),
    row(200, 1, `${CHROME} --remote-debugging-port=9222 --user-data-dir=/tmp/mine`),
    row(300, 1, "/opt/agent-browser daemon"),
    row(301, 300, `${CHROME} --remote-debugging-port=0`),
    row(400, 1, `${CHROME} --remote-debugging-port=0 --user-data-dir=/home/x/.claude-manager/browser/profiles/admin`),
    row(500, 1, `${CHROME}`), // the owner's everyday Chrome: no debugging channel
    row(600, 100, "/ms-playwright/firefox/firefox -juggler-pipe -no-remote"),
  ];
  const hits = detectSeen(rows, { ourPids: new Set([300]), ourDir: "/home/x/.claude-manager/browser", now: NOW });

  test("only root browsers with a debugging channel that are not ours", () => {
    expect(hits.map((h) => h.pid)).toEqual([102, 200, 600]);
  });

  test("kind, port and starter: under claude = known, no claude ancestor = Unknown", () => {
    expect(hits.find((h) => h.pid === 102)).toMatchObject({ kind: "chrome-debug-pipe", port: null, starter: { claudePid: 100 } });
    expect(hits.find((h) => h.pid === 200)).toMatchObject({ kind: "chrome-debug-port", port: 9222, starter: { claudePid: null, agentType: null } });
    expect(hits.find((h) => h.pid === 600)).toMatchObject({ kind: "firefox-juggler", starter: { claudePid: 100 } });
  });

  test("a hook note from the chain names the worker type", () => {
    const note = { session: "s-1", agentType: "tester", cwd: "/p", at: NOW - 20_000, ppid: 100 };
    const stray = { session: "s-2", agentType: "reviewer", cwd: "/q", at: NOW - 15_000, ppid: 999 };
    const [hit] = detectSeen(rows.filter((r) => r.pid <= 102), { ourPids: new Set(), notes: [note, stray], now: NOW });
    expect(hit!.starter).toEqual({ claudePid: 100, agentType: "tester", session: "s-1", cwd: "/p" });
  });
});

describe("seen files", () => {
  const hit = (pid: number, cmd = `${CHROME} --remote-debugging-port=9222`): SeenHit => ({ pid, command: cmd, kind: "chrome-debug-port", port: 9222, starter: { claudePid: null, agentType: null, session: null, cwd: null } });

  test("a hit keeps its id across scans, a new one gets the next id, a gone one is removed; ids are never reused", () => {
    const a = syncSeen([hit(10)], NOW, () => NOW - 5000);
    expect(a.map((s) => s.id)).toEqual(["b-seen-1"]);
    const b = syncSeen([hit(10), hit(11)], NOW + 5000, () => null);
    expect(b.map((s) => [s.id, s.firstSeen, s.lastSeen])).toEqual([["b-seen-1", NOW, NOW + 5000], ["b-seen-2", NOW + 5000, NOW + 5000]]);
    expect(syncSeen([hit(11)], NOW + 10_000, () => null).map((s) => s.id)).toEqual(["b-seen-2"]);
    expect(existsSync(join(seenDir(), "b-seen-1.json"))).toBe(false);
    expect(syncSeen([hit(12)], NOW + 15_000, () => null).map((s) => s.id)).toEqual(["b-seen-3"]);
  });

  test("seen files stay out of sessions/; only fresh ones count", () => {
    syncSeen([hit(10)], NOW, () => null);
    expect(readSessions()).toEqual([]);
    expect(freshSeen(NOW + SEEN_FRESH_MS).length).toBe(1);
    expect(freshSeen(NOW + SEEN_FRESH_MS + 1)).toEqual([]);
  });

  test("hook notes: written and read back, old ones dropped", () => {
    writeSeenNote({ session_id: "s-1", agent_type: "tester", cwd: "/p" }, 4242, NOW);
    writeSeenNote({ session_id: "s-0" }, 4241, NOW - 60 * 60_000);
    expect(readSeenNotes(NOW + 1000)).toEqual([{ session: "s-1", agentType: "tester", cwd: "/p", at: NOW, ppid: 4242 }]);
  });
});

describe("stopSeen safety", () => {
  const AB_CMD = `${CHROME} --remote-debugging-port=0 --user-data-dir=/tmp/agent-browser-x`;
  const fake = (over: Partial<StopDeps>) => {
    const killed: number[] = [];
    return { killed, deps: { commandOf: () => AB_CMD, startOf: () => NOW - 5000, kill: (pid: number) => void killed.push(pid), ...over } };
  };
  const record = (command: string) => syncSeen([{ pid: 77, command, kind: "chrome-debug-port", port: null, starter: { claudePid: null, agentType: null, session: null, cwd: null } }], NOW, () => NOW - 5000)[0]!.id;

  test("signals the recorded pid when its command still holds agent-browser and its start time matches", () => {
    const id = record(AB_CMD);
    const f = fake({});
    expect(stopSeen(id, f.deps).result).toBe("stopped");
    expect(f.killed).toEqual([77]);
    expect(readSeen()).toEqual([]);
  });

  test("refuses a browser agent-browser did not start, a reused pid, or another command; never signals", () => {
    const plain = record(`${CHROME} --remote-debugging-port=9222`);
    const f = fake({ commandOf: () => `${CHROME} --remote-debugging-port=9222` });
    expect(stopSeen(plain, f.deps).result).toBe("refused");
    const id = record(AB_CMD);
    expect(stopSeen(id, fake({ startOf: () => NOW + 60_000 }).deps).result).toBe("refused");
    expect(stopSeen(id, fake({ commandOf: () => "/usr/bin/agent-browser-other" }).deps).result).toBe("refused");
    const gone = fake({ commandOf: () => null });
    expect(stopSeen(id, gone.deps).result).toBe("gone");
    expect(stopSeen("b-seen-99", gone.deps).result).toBe("gone");
    expect([...f.killed, ...gone.killed]).toEqual([]);
  });
});

describe("the cap counts detected browsers", () => {
  let site: PageServer;
  beforeEach(async () => void (site = await start()));
  afterEach(() => site.stop());

  test("with every slot taken by detected browsers an agent's open is refused with their ids; none is closed", async () => {
    rig.deps.totalMem = () => 1024 ** 3; // cap 2
    mkdirSync(seenDir(), { recursive: true });
    const now = Date.now();
    for (const n of [1, 2]) writeFileSync(join(seenDir(), `b-seen-${n}.json`), JSON.stringify({ id: `b-seen-${n}`, pid: n, command: "x", kind: "chrome-debug-port", port: null, startedAt: null, starter: { claudePid: null, agentType: null, session: null, cwd: null }, firstSeen: now, lastSeen: now }));
    const open = () => openSession({ url: `${site.url}/account`, profile: "admin", task: "t" }, caller(), rig.deps);
    await expect(open()).rejects.toThrow(/At most 2 browsers.*b-seen-1, b-seen-2/);
    expect(readSeen().length).toBe(2);
    staleSeen(2);
    const s = await open();
    expect(readSessions().map((r) => r.id)).toEqual([s.id]);
  });
});

/** Makes a seen file stale, as if the scan stopped seeing it. */
function staleSeen(n: number) {
  writeFileSync(join(seenDir(), `b-seen-${n}.json`), JSON.stringify({ id: `b-seen-${n}`, lastSeen: 0, firstSeen: 0 }));
}
