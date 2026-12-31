import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { recordSync, syncTick } from "../src/commands/dashboard.sync.tick.ts";
import { configPath } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { hostStatePath } from "../src/host/host.paths.ts";
import type { SyncResult } from "../src/ingest/ingest.service.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { liveMeta } from "../src/server/dashboard.meta.ts";
import type { SyncMeta } from "../src/server/dashboard.types.ts";
import { CHANGED_BURST_MS, createManagersHub } from "../src/server/managers.ws.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { bump, bumpWrite, TOPICS, topicOf, versions, type Topic, type Versions } from "../src/server/topics.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let db: Database;
beforeEach(() => {
  db = openDb();
});
afterEach(() => {
  setPrivacy(false);
  db.close();
});

const TOKEN = "t".repeat(64); // test-only value
const settle = () => Bun.sleep(CHANGED_BURST_MS * 2);
const meta = (): SyncMeta => ({ synced_at: null, changed_at: null, error: null, warnings: [], interval_ms: 5000 });
const quiet: SyncResult = { files: 1, changed: 0, newRequests: 0, badLines: 0, recomputed: 0, unpriced: [], policyAudit: null, warnings: [], ms: 1 };

/** The topics whose counter moved while `fn` ran. */
async function bumped(fn: () => unknown): Promise<Topic[]> {
  const before = versions().v;
  await fn();
  return TOPICS.filter((t) => versions().v[t] !== before[t]);
}

test("topicOf names a topic only for the paths it knows; anything else is other", () => {
  expect(["/api/sessions/abc/timeline", "/api/overview", "/api/usage/teams"].map(topicOf)).toEqual(["usage", "usage", "usage"]);
  expect([topicOf("/api/managers"), topicOf("/api/config"), topicOf("/api/tasks/4")]).toEqual(["managers", "config", "tasks"]);
  expect(["/api/notes", "/api/sessionsx", "/api/tiers", "/api/nothing"].map(topicOf)).toEqual(["other", "other", "other", "other"]);
});

test("a write bumps its own topic and other; an unknown path may have changed anything; a heartbeat changes nothing", async () => {
  expect(await bumped(() => bumpWrite("/api/tasks/3/status"))).toEqual(["tasks", "other"]);
  expect(await bumped(() => bumpWrite("/api/notes"))).toEqual([...TOPICS]);
  expect(await bumped(() => bumpWrite("/api/voice/seen"))).toEqual([]);
  expect(await bumped(() => bumpWrite("/api/update/hold"))).toEqual([]);
});

test("repeating writes bump nothing; settings writes beside them still do", async () => {
  const quiet = ["/api/speech/transcribe", "/api/voice/stop", "/api/recordings", "/api/recordings/abcdef0123/parts", "/api/notes/abcdef0123", "/api/people-chat/dev1/read", "/api/chats/link", "/api/chats/-1001/send", "/api/browser/video/stats", "/api/since/seen", "/api/quick"];
  for (const p of quiet) expect([p, await bumped(() => bumpWrite(p))]).toEqual([p, []]);
  const loud = ["/api/voice/settings", "/api/voice/key", "/api/speech/order", "/api/speech/choice", "/api/people-chat/settings", "/api/peers/name", "/api/browser/video", "/api/browser/sessions/b-1/navigate", "/api/notes/abcdef0123/promote"];
  for (const p of loud) expect([p, await bumped(() => bumpWrite(p))]).toEqual([p, [...TOPICS]]);
});

test("a successful write through the API bumps, a refused one bumps nothing", async () => {
  const put = (token: string) =>
    handleRequest(
      new Request("http://127.0.0.1:5757/api/privacy", { method: "PUT", headers: { host: "127.0.0.1:5757", origin: "http://127.0.0.1:5757", "content-type": "application/json", "x-cm-token": token }, body: JSON.stringify({ on: false }) }),
      db, 5757, undefined, { readOnly: false, token: TOKEN },
    )!;
  let status = 0;
  expect(await bumped(async () => (status = (await put("wrong")).status))).toEqual([]);
  expect(status).toBe(403);
  expect(await bumped(async () => (status = (await put(TOKEN)).status))).toEqual([...TOPICS]);
  expect(status).toBe(200);
});

describe("the socket's changed frame", () => {
  const socket = () => {
    const got: ({ type: string } & Partial<Versions>)[] = [];
    const data = { deviceId: null, by: "loopback", keyboard: "loopback#1", hello: false, subs: new Set(), tsubs: new Set(), holders: new Map(), helloTimer: null };
    const ws = { data, readyState: 1, send: (s: string) => got.push(JSON.parse(s)), getBufferedAmount: () => 0, close: () => {} };
    return { got, ws: ws as never };
  };

  test("follows ready, comes once per burst, holds only counters, and waits for hello", async () => {
    const hub = createManagersHub({ readOnly: true, token: null }, 5757, { subscribe: (() => ({ close() {} })) as never });
    const [passed, silent] = [socket(), socket()];
    try {
      hub.websocket.open!(passed.ws);
      hub.websocket.open!(silent.ws);
      hub.websocket.message!(passed.ws, JSON.stringify({ type: "hello" }));
      // The hub also sends browser frames where a browser runs, so only `changed` is counted.
      const changed = () => passed.got.filter((f) => f.type === "changed");
      expect(passed.got[0]!.type).toBe("ready");
      expect(changed()).toHaveLength(1);
      for (let i = 0; i < 5; i++) bump("usage");
      await settle();
      expect(changed()).toHaveLength(2);
      expect(Object.keys(changed()[1]!).sort()).toEqual(["boot", "type", "v"]);
      expect(changed()[1]!.v).toEqual(versions().v);
      expect(silent.got).toEqual([]);
    } finally {
      hub.websocket.close!(passed.ws, 1000, "");
      hub.websocket.close!(silent.ws, 1000, "");
      hub.stop();
    }
  });
});

test("/api/meta carries the same counters", () => {
  expect((liveMeta(meta())() as { topics?: Versions }).topics).toEqual(versions());
});

test("a sync that found something bumps everything Claude's work can change; a quiet one bumps nothing", async () => {
  const state = meta();
  expect(await bumped(() => recordSync(state, quiet))).toEqual([]);
  expect(await bumped(() => recordSync(state, { ...quiet, changed: 1 }))).toEqual(["usage", "managers", "tasks", "other"]);
});

test("a change another process made to config.json or the host state is bumped by the next tick", async () => {
  const state = meta();
  const tick = () => syncTick(db, state, true, async () => quiet);
  const write = (path: string, text: string) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  write(configPath(), "{}");
  expect(await bumped(tick)).toEqual([]); // the first look only takes note
  expect(await bumped(tick)).toEqual([]);
  write(configPath(), JSON.stringify({ storePromptText: false }));
  expect(await bumped(tick)).toEqual([...TOPICS]);
  write(hostStatePath(), JSON.stringify({ managers: [] }));
  expect(await bumped(tick)).toEqual(["usage", "managers", "tasks", "other"]);
});
