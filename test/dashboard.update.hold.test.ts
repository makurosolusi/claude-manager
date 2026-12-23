import type { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { restartTick, type RestartTickDeps } from "../src/commands/dashboard.update.tick.ts";
import { markActor } from "../src/server/access.guard.ts";
import { HOLD_MS, HOLD_PATH, isHeld, resetHolds, setHold, updateHoldModule } from "../src/server/dashboard.update.hold.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { carriesFile, HOLD_BEAT_MS, holdBeat } from "../src/web/components/shell.system.tsx";

// test-only values
const PORT = 5999;
const TOKEN = "a".repeat(64);
const TAB = "0123abcd-ef";
const NO_DB = null as unknown as Database; // test-only: the route never touches the db
const SESSION: WriteSession = { readOnly: false, token: TOKEN };

const post = (body: unknown, headers: Record<string, string> = {}) =>
  new Request(`http://127.0.0.1:${PORT}${HOLD_PATH}`, { method: "POST", headers: { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": TOKEN, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const write = (req: Request) => updateHoldModule.write(req, NO_DB, HOLD_PATH, SESSION, PORT);

beforeEach(resetHolds);

describe("POST /api/update/hold", () => {
  test("a busy tab holds, its own idle clears it, another tab's idle does not", async () => {
    expect((await write(post({ tab: TAB, busy: true }))).status).toBe(200);
    expect((await write(post({ tab: "ffff0000-aa", busy: false }))).status).toBe(200);
    expect(isHeld()).toBe(true);
    await write(post({ tab: TAB, busy: false }));
    expect(isHeld()).toBe(false);
  });

  test("a tab that vanished holds for 3 minutes, not longer", () => {
    setHold(TAB, true, 1000);
    expect(isHeld(1000 + HOLD_MS - 1)).toBe(true);
    expect(isHeld(1000 + HOLD_MS)).toBe(false);
  });

  test("no token, an agent, or anything but a tab id and a flag is refused", async () => {
    expect((await write(post({ tab: TAB, busy: true }, { "x-cm-token": "nope" }))).status).toBe(403);
    const agent = post({ tab: TAB, busy: true });
    markActor(agent, "manager:x");
    expect((await write(agent)).status).toBe(403);
    for (const body of [{ tab: "a reason in words", busy: true }, { tab: TAB, busy: "yes" }, {}]) expect((await write(post(body))).status).toBe(400);
    expect(isHeld()).toBe(false);
  });
});

describe("restartTick", () => {
  let restarts = 0;
  const deps = (over: Partial<RestartTickDeps> = {}): RestartTickDeps => ({
    pending: () => true, uptimeMs: () => HOLD_MS, openTerminals: () => 0, held: () => false, recording: async () => false,
    restart: () => void restarts++, log: () => {}, ...over,
  });
  beforeEach(() => { restarts = 0; });

  test("restarts when an update waits and nothing would be cut", async () => {
    expect(await restartTick(deps())).toBe(true);
    expect(restarts).toBe(1);
  });

  test("waits without an update, just after start, with a terminal, a busy tab or a recording", async () => {
    for (const over of [{ pending: () => false }, { uptimeMs: () => HOLD_MS - 1 }, { openTerminals: () => 1 }, { held: () => true }, { recording: async () => true }]) {
      expect(await restartTick(deps(over))).toBe(false);
    }
    expect(restarts).toBe(0);
  });

  test("a terminal opened in the last moment stops the restart", async () => {
    let terminals = 0;
    expect(await restartTick(deps({ openTerminals: () => terminals, recording: async () => { terminals = 1; return false; } }))).toBe(false);
    expect(restarts).toBe(0);
  });

  test("a check that fails does not restart, and says why", async () => {
    const lines: string[] = [];
    expect(await restartTick(deps({ recording: async () => { throw new Error("host timed out"); }, log: (l) => void lines.push(l) }))).toBe(false);
    expect(lines.join()).toContain("host timed out");
    expect(restarts).toBe(0);
  });
});

describe("the tab's side", () => {
  test("posts on becoming busy, once a minute while busy, and clears once when idle", () => {
    let now = 0;
    const sent: boolean[] = [];
    const beat = holdBeat((busy) => void sent.push(busy), () => now);
    beat(false);
    beat(true);
    now = HOLD_BEAT_MS - 1;
    beat(true);
    now = HOLD_BEAT_MS;
    beat(true);
    beat(false);
    beat(false);
    expect(sent).toEqual([true, true, false]);
  });

  test("a request that carries a file counts as an upload, a JSON one does not", () => {
    for (const body of [new Blob(["x"]), new FormData(), new ArrayBuffer(1), new Uint8Array(1)]) expect(carriesFile(body)).toBe(true);
    for (const body of ["{}", undefined, null]) expect(carriesFile(body)).toBe(false);
  });
});
