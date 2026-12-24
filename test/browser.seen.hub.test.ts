import { afterEach, beforeEach, expect, test } from "bun:test";
import { detectSeen, readSeen } from "../src/browser/browser.seen.ts";
import type { PsRow, RowsResult } from "../src/machine/process.scan.ts";
import { createSeenHub, seenView } from "../src/server/browser.seen.hub.ts";
import { makeRig, type Rig } from "./browser/session.deps";

// The dashboard's detected-browser scan over fake `ps` rows: its list, its error, and change-only pushes.

let rig: Rig;
beforeEach(() => void (rig = makeRig()));
afterEach(() => rig.stop());

const SLOW = 60_000; // test-only: the timer must not fire; scans are called by hand
const row = (pid: number, ppid: number, command: string): PsRow => ({ pid, ppid, uid: 501, ageSec: 5, rssKb: 1, cpu: 0, stat: "S", tty: "??", command });
const CLAUDE = row(10, 1, "claude");
const BROWSER = row(11, 10, "chromium --remote-debugging-pipe --user-data-dir=/tmp/secret-project");

test("program, test-copy name and whether Stop is allowed, from the profile folder or the daemon above", () => {
  const view = (command: string, above = "/sbin/launchd") => {
    const [hit] = detectSeen([row(1, 0, above), row(2, 1, command)], { ourPids: new Set() });
    return seenView({ ...hit!, id: "b-seen-1", startedAt: null, firstSeen: 1, lastSeen: 1 });
  };
  const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=0";
  expect(view(`${chrome} --user-data-dir=/tmp/t/cm/browser/profiles/default`)).toMatchObject({ program: "Chrome", copy: "cm", canStop: false });
  expect(view(chrome, "/tmp/t/copy2/browser/bin/agent-browser-1.2.3 daemon")).toMatchObject({ copy: "copy2" });
  expect(view(`${chrome} --user-data-dir=/tmp/mine`, "/usr/bin/agent-browser")).toMatchObject({ copy: null, canStop: false });
  expect(view("/u/.agent-browser/browsers/chrome/Google Chrome for Testing --remote-debugging-pipe")).toMatchObject({ program: "Chrome", canStop: true });
  expect(view("/a/Microsoft Edge.app/Contents/MacOS/Microsoft Edge --remote-debugging-port=9222")).toMatchObject({ program: "Edge" });
  expect(view("/a/firefox -juggler-pipe")).toMatchObject({ program: "Firefox" });
  expect(view("/a/electron --remote-debugging-port=9222")).toMatchObject({ program: null });
});

test("lists detected browsers without pid or command line,pushes only on change, keeps the scan error", async () => {
  let result: RowsResult = { supported: true, rows: [CLAUDE, BROWSER] };
  let pushes = 0;
  const hub = createSeenHub({ scanMs: SLOW, listRows: async () => result, startOf: () => null, onChange: () => pushes++ });
  try {
    await hub.scan();
    expect(hub.state()).toEqual({ seen: [{ id: "b-seen-1", kind: "chrome-debug-pipe", starter: { agentType: null, cwd: null }, firstSeen: expect.any(Number), program: "Chromium", copy: null, canStop: false }], error: null });
    expect(JSON.stringify(hub.state())).not.toContain("secret-project");
    expect(pushes).toBe(1);
    await hub.scan();
    expect(pushes).toBe(1); // same list: no push
    result = { supported: true, rows: [row(12, 1, "chromium --remote-debugging-port=9222")] };
    await hub.scan();
    expect(hub.state().seen).toMatchObject([{ id: "b-seen-2", starter: null }]); // no claude ancestor: Unknown
    expect(readSeen().map((s) => s.id)).toEqual(["b-seen-2"]);
    result = { supported: true, rows: [], error: "process scan: ps failed, exit 1" };
    await hub.scan();
    expect(hub.state()).toMatchObject({ seen: [{ id: "b-seen-2" }], error: "process scan: ps failed, exit 1" });
    expect(pushes).toBe(3);
  } finally {
    hub.stop();
  }
});
