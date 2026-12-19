import { afterEach, beforeEach, expect, test } from "bun:test";
import { readSeen } from "../src/browser/browser.seen.ts";
import type { PsRow, RowsResult } from "../src/machine/process.scan.ts";
import { createSeenHub } from "../src/server/browser.seen.hub.ts";
import { makeRig, type Rig } from "./browser/session.deps";

// The dashboard's detected-browser scan over fake `ps` rows: its list, its error, and change-only pushes.

let rig: Rig;
beforeEach(() => void (rig = makeRig()));
afterEach(() => rig.stop());

const SLOW = 60_000; // test-only: the timer must not fire; scans are called by hand
const row = (pid: number, ppid: number, command: string): PsRow => ({ pid, ppid, uid: 501, ageSec: 5, rssKb: 1, cpu: 0, stat: "S", tty: "??", command });
const CLAUDE = row(10, 1, "claude");
const BROWSER = row(11, 10, "chromium --remote-debugging-pipe --user-data-dir=/tmp/secret-project");

test("lists detected browsers without pid or command line, pushes only on change, keeps the scan error", async () => {
  let result: RowsResult = { supported: true, rows: [CLAUDE, BROWSER] };
  let pushes = 0;
  const hub = createSeenHub({ scanMs: SLOW, listRows: async () => result, startOf: () => null, onChange: () => pushes++ });
  try {
    await hub.scan();
    expect(hub.state()).toEqual({ seen: [{ id: "b-seen-1", kind: "chrome-debug-pipe", starter: { agentType: null, cwd: null }, firstSeen: expect.any(Number) }], error: null });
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
