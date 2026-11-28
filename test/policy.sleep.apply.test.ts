import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { type Config, loadConfig } from "../src/config/config.store.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { uninstall } from "../src/install/uninstall.service.ts";
import { applyPolicy, sleepOn } from "../src/policy/policy.apply.ts";
import { policySnapshotPath } from "../src/policy/policy.paths.ts";
import { applyPreset, setCell } from "../src/policy/policy.service.ts";
import { SLEEP_KEEP } from "../src/policy/policy.sleep.constants.ts";
import { listSleeps, sleepDir } from "../src/policy/sleep.store.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const NO_MANAGED = { managed: [] as string[] }; // test-only: never read the machine's managed settings
const HOUR = 3_600_000;
const json = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const settings = () => json(join(ctx.claude, "settings.json"));
const balanced = (c: Config) => applyPreset(c, "balanced", "user");

function repo(): string {
  const dir = join(ctx.home, "repo");
  mkdirSync(join(dir, ".git"), { recursive: true });
  return realpathSync(dir);
}

async function enforced(build: (c: Config) => Config = balanced): Promise<void> {
  await install(resolveTarget("user"), await loadConfig());
  await applyPolicy(build);
}

/** A sleep that started 9 h ago with the default 8 h window, so it is already over. */
const expiredSleep = () => sleepOn({ projectDir: repo() }, { ...NO_MANAGED, now: new Date(Date.now() - 9 * HOUR) });

describe("sleep never loosens the owner's main cells", () => {
  test("an owner override edit: deny on main stays deny in the compiled sleep row", async () => {
    await enforced((c) => setCell(balanced(c), "main", "edit", "deny"));
    await sleepOn({ projectDir: repo() }, NO_MANAGED);
    const row = json(policySnapshotPath()).sleep.mainRow;
    expect(row.edit).toBe("deny");
    expect(row.read).toBe("allow");
    expect(row.test).toBe("default");
  });
});

describe("an expired sleep is never written back", () => {
  test("applyPreset after until: no denyInsteadOfPrompting, sleep moves to lastSleep (how auto)", async () => {
    await enforced();
    await expiredSleep();
    expect(settings().permissions.denyInsteadOfPrompting).toBe(true);
    const { config } = await applyPolicy(balanced);
    expect(settings().permissions.denyInsteadOfPrompting).toBeUndefined();
    expect(json(policySnapshotPath()).sleep).toBeUndefined();
    expect(config.policy!.sleep).toBeUndefined();
    expect(config.policy!.lastSleep!.how).toBe("auto");
    expect((await loadConfig()).policy!.lastSleep!.how).toBe("auto");
  });

  for (const [label, start] of [["asleep", () => sleepOn({ projectDir: repo() }, NO_MANAGED)], ["expired", expiredSleep]] as const) {
    test(`uninstall while ${label} clears the sleep (lastSleep how off)`, async () => {
      await enforced();
      await start();
      await uninstall(resolveTarget("user"));
      const policy = (await loadConfig()).policy!;
      expect(policy.sleep).toBeUndefined();
      expect(policy.lastSleep!.how).toBe("off");
    });
  }
});

describe("sleepOn prunes old sleeps", () => {
  test("keeps the SLEEP_KEEP newest sleep dirs", async () => {
    for (let d = 1; d <= 7; d++) sleepDir(`2026-11-0${d}T01:00:00Z`);
    await enforced();
    await sleepOn({ projectDir: repo() }, NO_MANAGED);
    expect(SLEEP_KEEP).toBe(5);
    expect(listSleeps()).toEqual(["2026-11-07T01-00-00Z", "2026-11-06T01-00-00Z", "2026-11-05T01-00-00Z", "2026-11-04T01-00-00Z", "2026-11-03T01-00-00Z"]);
  });
});
