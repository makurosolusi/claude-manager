import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { finalizeSleepTick, syncTick } from "../src/commands/dashboard.command.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import type { HostEvent } from "../src/host/host.event.types.ts";
import { sleepVerbs } from "../src/host/host.sleep.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { applyPolicy, sleepOn } from "../src/policy/policy.apply.ts";
import { setProtect } from "../src/policy/policy.service.ts";
import { readSleepEvents } from "../src/policy/sleep.events.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import type { SyncMeta } from "../src/server/dashboard.types.ts";
import type { SleepState } from "../src/server/policy.types.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { useTempHome } from "./test.home.ts";

// A sleep that ends by its timer (the dashboard's sync tick finishes it): the page must hear about it, not wait for a reload.

const ctx = useTempHome();
const PORT = 5757; // test-only: only part of a Request URL, nothing listens
const RO: WriteSession = { readOnly: true, token: null };
const HOUR = 3_600_000;
let db: Database;
let repo: string;

const sleepState = async () =>
  (await (await handleRequest(new Request(`http://127.0.0.1:${PORT}/api/policy/sleep`), db, PORT, undefined, RO) as Response).json()) as SleepState;
const quiet = async <T,>(fn: () => Promise<T>): Promise<T> => {
  const log = console.log;
  console.log = () => undefined;
  try { return await fn(); } finally { console.log = log; }
};
/** A sleep started two hours ago that ends in one hour; returns its end as a Date. */
async function startShortSleep(): Promise<Date> {
  await sleepOn({ projectDir: repo, until: new Date(Date.now() + HOUR).toISOString() }, { now: new Date(Date.now() - 2 * HOUR) });
  return new Date(Date.parse((await loadConfig()).policy!.sleep!.until));
}

beforeEach(async () => {
  db = openDb();
  mkdirSync(join(ctx.home, "repo", ".git"), { recursive: true });
  repo = realpathSync(join(ctx.home, "repo"));
  await install(resolveTarget("user"), await loadConfig());
  await applyPolicy((c) => setProtect(c, "ask"));
});
afterEach(() => db.close());

describe("a sleep that ends by its timer", () => {
  test("the API reads asleep, then ended once the sync tick has passed the end (that part always worked)", async () => {
    const until = await startShortSleep();
    expect((await sleepState()).sleep?.state).toBe("asleep");
    await quiet(() => finalizeSleepTick(false, new Date(until.getTime() + 1)));
    const after = await sleepState();
    expect(after.sleep).toMatchObject({ state: "ended" });
    expect(after.sleep?.endedAt).toBe(new Date(until.getTime() + 1).toISOString());
  });

  test("finishing it logs one `expire` event and the host turns it into the one `sleep` push", async () => {
    const until = await startShortSleep();
    const pushed: HostEvent[] = [];
    const verbs = sleepVerbs({ emit: (e) => void pushed.push(e) });
    await quiet(() => finalizeSleepTick(false, until, loadConfig, { poke: async () => void verbs["sleep.changed"]!({}, undefined as never) }));
    expect(readSleepEvents().at(-1)).toMatchObject({ action: "expire", by: "auto", until: until.toISOString() });
    expect(pushed).toHaveLength(1);
    expect(pushed[0]).toMatchObject({ type: "sleep", event: { action: "expire" } });
  });

  test("nothing is logged or pushed while the sleep is still on, or when there is none", async () => {
    const until = await startShortSleep();
    const poked: string[] = [];
    const poke = async () => void poked.push("poke");
    await quiet(() => finalizeSleepTick(false, new Date(until.getTime() - 1), loadConfig, { poke }));
    await quiet(() => finalizeSleepTick(false, until, loadConfig, { poke })); // ends it
    await quiet(() => finalizeSleepTick(false, new Date(until.getTime() + HOUR), loadConfig, { poke })); // nothing left
    expect(poked).toEqual(["poke"]);
    expect(readSleepEvents().filter((e) => e.action === "expire")).toHaveLength(1);
  });

  test("the sync tick moves `changed_at`, so the pages that refetch on it (policy, banner, overview) show the end", async () => {
    const until = await startShortSleep();
    const meta: SyncMeta = { synced_at: null, changed_at: null, error: null, warnings: [], interval_ms: 1 };
    await quiet(() => syncTick(db, meta, false, async () => ({ newRequests: 0, changed: 0, warnings: [] }) as never, new Date(until.getTime() + 1000)));
    expect((await loadConfig()).policy!.sleep).toBeUndefined();
    expect(meta.changed_at).not.toBeNull();
  });

  test("a read-only dashboard ends nothing and says nothing", async () => {
    const until = await startShortSleep();
    const poked: string[] = [];
    await quiet(() => finalizeSleepTick(true, new Date(until.getTime() + 1), loadConfig, { poke: async () => void poked.push("poke") }));
    expect(poked).toEqual([]);
    expect(readSleepEvents()).toEqual([]);
    expect((await loadConfig()).policy!.sleep).toBeDefined();
  });
});
