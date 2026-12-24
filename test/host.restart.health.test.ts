// #456: a chat cut off by a host restart works again after his next message; the open page must stop saying it is cut off.
import { expect, test } from "bun:test";
import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { MIN_CLAUDE } from "../src/host/health.context.ts";
import { hostCall, hostSubscribe } from "../src/host/host.client.ts";
import { startManagerHost } from "../src/host/host.daemon.ts";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import { projectIn } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`; // test-only

test("cut off by a restart: the warning stays while it is cut, and leaves the open page when the chat works again", async () => {
  const log = join(home.home, "e2e.log");
  writeFileSync(log, "");
  const boot = () => startManagerHost({
    settings: { ...MANAGERS_DEFAULTS, approvalTimeoutMin: 0 }, claudeVersion: async () => MIN_CLAUDE,
    registry: { claudeBin: ["bun", join(import.meta.dir, "fixtures", "fake-claude-queue.ts")], env: { PATH: process.env.PATH, FAKE_LOG: log, CLAUDE_MANAGER_TEST_PID: String(process.pid) }, timeouts: { sigintAfterMs: 2000, sigtermAfterMs: 1000 } },
  });
  const until = async (ok: () => boolean, what: string) => { for (const end = Date.now() + 8000; !ok(); await Bun.sleep(10)) if (Date.now() > end) throw new Error(`no ${what}`); };
  let host = await boot();
  let stop = () => {};
  try {
    const m = await hostCall<ManagerRecord>({ verb: "start", args: { cwd: projectIn(home.home) } });
    await hostCall({ verb: "send", args: { managerId: m.id, text: "HOLD the release", uuid: u(1), owner: true } });
    await until(() => readFileSync(log, "utf8").includes("HOLD"), "first turn");
    await host.shutdown("test");
    host = await boot();
    const seen: HostEvent[] = [];
    stop = hostSubscribe(m.id, (e) => seen.push(e));
    const codes = () => seen.flatMap((e) => (e.type === "health" ? [e.health.map((w) => w.code)] : []));
    await until(() => codes().length > 0, "warning");
    expect(codes().at(-1)).toContain("host-restart"); // still cut: the strip and its Resume stay
    await hostCall({ verb: "send", args: { managerId: m.id, text: "go on", uuid: u(2), owner: true } });
    await until(() => codes().length > 1 && !codes().at(-1)!.includes("host-restart"), "end of the warning");
  } finally {
    stop();
    await host.shutdown("test");
  }
}, 30_000);
