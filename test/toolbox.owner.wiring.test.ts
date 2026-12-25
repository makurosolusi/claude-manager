import { afterEach, expect, test } from "bun:test";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { MIN_CLAUDE } from "../src/host/health.context.ts";
import { hostCall } from "../src/host/host.client.ts";
import { startManagerHost, type DaemonHandle } from "../src/host/host.daemon.ts";
import { readDashboardKey, writeDashboardKey } from "../src/telegram/telegram.dashkey.ts";
import type { TelegramHostDeps } from "../src/telegram/telegram.host.ts";
import { useTempHome } from "./test.home.ts";
import { makeTool, projectDir } from "./toolbox.fixture.ts";

// The real host on a temporary home: one key per boot, the same for the owner's Telegram and toolbox verbs.

let daemon: DaemonHandle | undefined;
afterEach(async () => {
  await daemon?.shutdown("test");
  daemon = undefined;
});
const ctx = useTempHome();

async function boot(telegram: Partial<TelegramHostDeps>): Promise<string> {
  daemon = await startManagerHost({ settings: { ...MANAGERS_DEFAULTS, approvalTimeoutMin: 0 }, claudeVersion: async () => MIN_CLAUDE, telegram });
  return (await readDashboardKey())!;
}
const archive = (key: string) => hostCall({ verb: "tools.owner", args: { action: "archive", id: "t1", by: "Ana", key } });

test("the owner can archive while Telegram cannot start, and the last boot's key no longer passes", async () => {
  makeTool("t1", { cwd: projectDir(ctx.home) });
  const old = writeDashboardKey();
  const key = await boot({ services: () => { throw new Error("no database"); } });
  await expect(hostCall({ verb: "telegram.unpair", args: { key } })).rejects.toThrow("no database");
  await expect(archive(old)).rejects.toMatchObject({ status: 403 });
  expect(await archive(key)).toEqual({ ok: true });
}, 30_000);

test("Telegram and the toolbox take the same key", async () => {
  makeTool("t1", { cwd: projectDir(ctx.home) });
  const key = await boot({ secrets: async () => [] });
  await expect(hostCall({ verb: "telegram.unpair", args: { key: "other" } })).rejects.toMatchObject({ status: 403 });
  await hostCall({ verb: "telegram.unpair", args: { key } });
  expect(await archive(key)).toEqual({ ok: true });
}, 30_000);
