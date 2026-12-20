import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { saveCarried } from "../src/host/workers.carry.ts";
import type { CarriedWorker } from "../src/host/workers.types.ts";
import { brainFixture, disposers } from "./host.brain.fixture.ts";
import { useTempHome } from "./test.home.ts";

afterEach(async () => {
  for (const d of disposers.splice(0).reverse()) await d();
});
const home = useTempHome();
const { rec, setup } = brainFixture(home);

const worker = (id: string, description: string): CarriedWorker => ({
  view: { taskId: id, agentId: id, type: "coder", description, status: "stopped", by: "host", startedAt: "2026-12-16T08:00:00Z", lastTool: null, unsafe: false, transcriptPath: null },
  brief: { type: "coder", description, prompt: "work" },
});

describe("the first turn after an outage", () => {
  // The outage note now comes from the manager's WorkerRegistry (`outageNote`, test/workers.outage.test.ts), not from the brain.
  test("the brain no longer adds it, with hooks installed or not", () => {
    const m = rec();
    saveCarried(m.id, [worker("w1", "Fix the login bug")]);
    const hooks = [{ scope: "user", hooks: ["SessionStart"], settingsPath: join(home.claude, "settings.json") }] as never;
    for (const { brain } of [setup(), setup({ installs: () => hooks })]) expect(brain.firstTurn(m, "hello")).not.toContain("outage");
  });

  test("a manager with no saved workers gets its turn unchanged (hooks installed)", () => {
    const hooks = [{ scope: "user", hooks: ["SessionStart"], settingsPath: join(home.claude, "settings.json") }] as never;
    expect(setup({ installs: () => hooks }).brain.firstTurn(rec(), "hello")).toBe("hello");
  });
});
