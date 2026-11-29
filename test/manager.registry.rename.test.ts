import { afterEach, describe, expect, test } from "bun:test";
import { CliError } from "../src/cli.error.ts";
import { MANAGER_NAME_MAX, type HostState, type ManagerRecord } from "../src/host/host.types.ts";
import { regs, setup, T0 } from "./manager.registry.fixture.ts";

afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});

// test-only record: suspended, so no child is spawned
const rec = { id: "n-1", cwd: "/x", projectKey: "-x", brainKey: "-x", agent: "manager", mode: "chat", pinned: false, transcriptPath: null,
  createdAt: new Date(T0).toISOString(), lastEventAt: null, pid: null, exit: null, restarts: [], status: "suspended" } as ManagerRecord;

describe("ManagerRegistry.rename", () => {
  test("trims and persists the name across a registry reload; null clears it", async () => {
    let saved: HostState | undefined;
    const first = setup({ state: { version: 1, managers: [{ ...rec }], pins: {} }, save: (st) => void (saved = structuredClone(st)) });
    expect((await first.reg.rename("n-1", "  Shipping  ", "loopback")).name).toBe("Shipping");
    expect(setup({ state: saved }).reg.list()[0]!.name).toBe("Shipping");
    const cleared = await first.reg.rename("n-1", null, "loopback");
    expect(cleared).not.toHaveProperty("name");
    expect(setup({ state: saved }).reg.list()[0]).not.toHaveProperty("name");
  });

  test("strips control and bidi characters host-side; a name empty after stripping is a 400", async () => {
    const s = setup({ state: { version: 1, managers: [{ ...rec }], pins: {} } });
    expect((await s.reg.rename("n-1", "Ship‮ping\u0000", "loopback")).name).toBe("Shipping");
    const err = await s.reg.rename("n-1", "‮\u0007", "loopback").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
  });

  test("400 on an empty, blank or over-long name; 404 on an unknown id", async () => {
    const s = setup({ state: { version: 1, managers: [{ ...rec }], pins: {} } });
    for (const bad of ["", "   ", "x".repeat(MANAGER_NAME_MAX + 1)]) {
      const err = await s.reg.rename("n-1", bad, "loopback").catch((e: unknown) => e);
      expect(err).toBeInstanceOf(CliError);
      expect((err as CliError).reason).toBe("invalid");
    }
    expect((await s.reg.rename("n-1", "x".repeat(MANAGER_NAME_MAX), "loopback")).name).toHaveLength(MANAGER_NAME_MAX);
    const missing = await s.reg.rename("nope", "x", "loopback").catch((e: unknown) => e);
    expect((missing as CliError).reason).toBe("not_found");
  });
});
