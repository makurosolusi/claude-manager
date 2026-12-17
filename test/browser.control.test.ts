import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimHandBack, formatSpan, handBackNote, isReadOnly, pausedMessage, READ_ONLY_VERBS, setControl, TAKEOVER_WAIT_MS, waitForAgent } from "../src/browser/browser.control.ts";
import { claimSession, readSession, removeSession, updateSession, type StoredSession } from "../src/browser/browser.registry.ts";

let home: string;
let saved: string | undefined;
let id: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "bctl-"));
  saved = process.env.CLAUDE_MANAGER_HOME;
  process.env.CLAUDE_MANAGER_HOME = home;
  id = claimSession("abc", (i): StoredSession => ({
    id: i, owner: { callerId: "abc", agent: "agent", task: "" }, profile: "admin", clone: null, streamPort: null, daemonPid: null,
    createdAt: 1, lastBeat: 1, lastAction: "open", url: "example.com/", control: "agent", attention: null, headed: false,
  })).id;
});
afterEach(() => {
  if (saved === undefined) delete process.env.CLAUDE_MANAGER_HOME; else process.env.CLAUDE_MANAGER_HOME = saved;
  rmSync(home, { recursive: true, force: true });
});

describe("verbs and texts", () => {
  test("read-only verbs are snapshot, get, screenshot; there is no url verb", () => {
    expect([...READ_ONLY_VERBS]).toEqual(["snapshot", "get", "screenshot", "wait", "is", "console", "errors"]);
    expect(isReadOnly("get")).toBe(true);
    for (const v of ["click", "open", "url", "fill", "", undefined]) expect(isReadOnly(v)).toBe(false);
  });

  test("the refusal and hand-back note read as the plan words them", () => {
    expect(pausedMessage("b-x-1")).toBe("Owner has control of b-x-1. Run `claude-manager browser wait`, then snapshot again.");
    expect(formatSpan(192_000)).toBe("3m12s");
    expect(formatSpan(45_000)).toBe("45s");
    expect(handBackNote(192_000, "example.com/a")).toBe("Owner used this browser for 3m12s; page now example.com/a. Re-snapshot.");
  });
});

describe("setControl", () => {
  test("owner then agent records the span once; claimHandBack hands it out a single time", async () => {
    expect((await setControl(id, "owner", "dashboard", 1_000))?.control).toBe("owner");
    expect(readSession(id)?.ownerSince).toBe(1_000);
    expect(readSession(id)?.controlBy).toBe("dashboard");
    expect(claimHandBack(id)).toBeNull();
    await setControl(id, "agent", "dashboard", 1_000 + 192_000);
    const s = readSession(id)!;
    expect(s.control).toBe("agent");
    expect(s.ownerSince).toBeNull();
    expect(claimHandBack(id)).toBe(192_000);
    expect(claimHandBack(id)).toBeNull();
  });

  test("setting the control it already has changes nothing; a missing session is null", async () => {
    await setControl(id, "owner", "a", 5);
    await setControl(id, "owner", "b", 9);
    expect(readSession(id)?.ownerSince).toBe(5);
    expect(await setControl("b-nope-1", "owner", "a")).toBeNull();
  });

  test("a control change counts as activity: a hand-back after a long takeover is not idle", async () => {
    const t = Date.now();
    updateSession(id, (r) => void (r.lastBeat = t - 40 * 60_000));
    await setControl(id, "owner", "dashboard", t - 30 * 60_000);
    await setControl(id, "agent", "dashboard", t);
    expect(readSession(id)!.lastBeat).toBeGreaterThanOrEqual(t);
  });

  test("taking control waits for a running verb, then records the agent's last action", async () => {
    const t = Date.now();
    updateSession(id, (r) => void ((r.acting = t), (r.lastAction = "click")));
    setTimeout(() => updateSession(id, (r) => void (r.acting = null)), 300);
    const s = (await setControl(id, "owner", "dashboard"))!;
    expect(Date.now() - t).toBeGreaterThanOrEqual(250);
    expect(s.control).toBe("owner");
    expect(s.lastAction).toBe("click");
  });

  test("a verb that never finishes delays the takeover by 3 s at most", async () => {
    const t = Date.now();
    updateSession(id, (r) => void (r.acting = t));
    expect((await setControl(id, "owner", "dashboard"))?.control).toBe("owner");
    expect(Date.now() - t).toBeLessThan(TAKEOVER_WAIT_MS + 1_500);
  });
});

describe("waitForAgent", () => {
  test("returns at once when the agent already holds the browser", async () => {
    expect((await waitForAgent(id, { pollMs: 10 })).reason).toBe("agent");
  });

  test("waits for the hand-back, seen through the file's stat", async () => {
    await setControl(id, "owner", "dashboard");
    setTimeout(() => void setControl(id, "agent", "dashboard"), 120);
    const r = await waitForAgent(id, { pollMs: 20, maxMs: 5_000 });
    expect(r.reason).toBe("agent");
    expect(r.waitedMs).toBeGreaterThanOrEqual(100);
  });

  test("gives up after maxMs while the owner still has control, and reports a closed session", async () => {
    await setControl(id, "owner", "dashboard");
    expect((await waitForAgent(id, { pollMs: 10, maxMs: 80 })).reason).toBe("timeout");
    setTimeout(() => removeSession(id), 60);
    expect((await waitForAgent(id, { pollMs: 10, maxMs: 5_000 })).reason).toBe("gone");
  });
});
