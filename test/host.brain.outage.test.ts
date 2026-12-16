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

const worker = (id: string, by: "host" | "owner", description: string): CarriedWorker => ({
  view: { taskId: id, agentId: id, type: "coder", description, status: "stopped", by, startedAt: "2026-12-16T08:00:00Z", lastTool: null, unsafe: false, transcriptPath: null },
  brief: { type: "coder", description, prompt: "work" },
});

describe("the first turn after an outage", () => {
  test("lists the worker the host stopped, not the owner-stopped one, with hooks installed or not", () => {
    const m = rec();
    saveCarried(m.id, [worker("w1", "host", "Fix the login bug"), worker("w2", "owner", "Owner stopped this")]);
    const hooks = [{ scope: "user", hooks: ["SessionStart"], settingsPath: join(home.claude, "settings.json") }] as never;
    for (const { brain } of [setup(), setup({ installs: () => hooks })]) {
      const turn = brain.firstTurn(m, "hello");
      expect(turn).toContain("coder: Fix the login bug: stopped by the outage: relaunch it or report it");
      expect(turn).not.toContain("Owner stopped this");
      expect(turn).toEndWith("hello");
    }
  });

  test("a manager with no saved workers gets its turn unchanged (hooks installed)", () => {
    const hooks = [{ scope: "user", hooks: ["SessionStart"], settingsPath: join(home.claude, "settings.json") }] as never;
    expect(setup({ installs: () => hooks }).brain.firstTurn(rec(), "hello")).toBe("hello");
  });
});
