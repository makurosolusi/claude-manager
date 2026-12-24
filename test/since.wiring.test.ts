import { afterEach, expect, test } from "bun:test";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { MIN_CLAUDE } from "../src/host/health.context.ts";
import { hostCall } from "../src/host/host.client.ts";
import { startManagerHost, type DaemonHandle } from "../src/host/host.daemon.ts";
import { sinceState } from "../src/since/since.away.ts";
import type { SinceView } from "../src/since/since.types.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { applyStep, upsertTask } from "../src/tasks/tasks.store.ts";
import { useTempHome } from "./test.home.ts";

// The real host on a temporary home: the pages' own `voice.seen` ping ends an absence, and it outlives a restart of the host.

let daemon: DaemonHandle | undefined;
afterEach(async () => { await daemon?.shutdown("test"); daemon = undefined; });
const home = useTempHome();
const boot = async () => { daemon = await startManagerHost({ settings: { ...MANAGERS_DEFAULTS, approvalTimeoutMin: 0 }, claudeVersion: async () => MIN_CLAUDE, registry: { claudeBin: ["false"], env: { HOME: home.home } } }); };
const get = () => hostCall<SinceView | null>({ verb: "since.get", args: {} });
const HOUR = 3_600_000;

test("a click on any page ends the absence at that moment, a heartbeat does not; seen once, it stays seen after a restart", async () => {
  const from = Date.now() - 2 * HOUR;
  const db = openTasksDb();
  sinceState(db).set("mark", JSON.stringify({ here: from, open: null }));
  const { task } = upsertTask(db, { project: "p", cwd: "/work/app", managerId: "m1", title: "Menu", source: "manager", status: "in_progress" }, "host", from);
  applyStep(db, task, { status: "done", why: null, history: [{ kind: "status", field: "status", old: "in_progress", new: "done" }] }, "host", from + HOUR);
  db.close();
  await boot();
  await hostCall({ verb: "voice.seen", args: { visible: true, audio: false, input: false } });
  const before = (await get())!;
  await Bun.sleep(20);
  expect((await get())!.span.to).toBeGreaterThan(before.span.to); // still away
  await hostCall({ verb: "voice.seen", args: { visible: true, audio: false, input: true } });
  const back = (await get())!;
  await Bun.sleep(20);
  expect(await get()).toEqual(back);
  expect(back).toMatchObject({ span: { from }, finished: { count: 1, items: [{ title: "Menu" }] } });
  await daemon!.shutdown("test");
  await boot();
  expect((await get())!.span).toEqual(back.span);
  expect(await hostCall<{ closed: boolean }>({ verb: "since.seen", args: { from } })).toEqual({ closed: true });
  await daemon!.shutdown("test");
  await boot();
  expect(await get()).toMatchObject({ span: back.span, seen: true });
}, 60_000);
