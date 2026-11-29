import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { openDb } from "../src/db/db.schema.ts";
import type { AgentEntry } from "../src/managers/outside.sessions.ts";
import { AGENTS_CACHE_MS, outsideNow, resetAgentsCache } from "../src/server/managers.service.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
let db: Database;
let spawns = 0;
let release: () => void = () => {};
beforeEach(() => {
  db = openDb();
  spawns = 0;
  // test-only runner: counts spawns and stays in flight until released
  resetAgentsCache(() => {
    spawns++;
    return new Promise<AgentEntry[]>((resolve) => (release = () => resolve([])));
  });
});
afterEach(() => {
  resetAgentsCache();
  db.close();
});

test("concurrent calls share one in-flight `claude agents` spawn", async () => {
  const now = Date.now();
  const calls = [outsideNow(db, now), outsideNow(db, now + 1), outsideNow(db, now + 2)];
  expect(spawns).toBe(1);
  release();
  expect(await Promise.all(calls)).toEqual([[], [], []]);
});

test("calls within the TTL spawn nothing; the first call after it spawns again", async () => {
  const now = Date.now();
  const first = outsideNow(db, now);
  release();
  await first;
  await outsideNow(db, now + AGENTS_CACHE_MS - 1);
  expect(spawns).toBe(1);
  const later = outsideNow(db, now + AGENTS_CACHE_MS);
  release();
  await later;
  expect(spawns).toBe(2);
  expect(AGENTS_CACHE_MS).toBe(60_000);
});
