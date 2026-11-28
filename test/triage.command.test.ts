import { describe, expect, test } from "bun:test";
import { CliError } from "../src/cli.error.ts";
import { runTriage, type TriageDeps } from "../src/commands/triage.command.ts";
import { smartSettings } from "../src/config/config.smart.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { HostDownError } from "../src/host/host.client.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

type Stats = { decisions: number; agreement: number; since: string | null; today?: { calls: number; spentUsd: number } } | "down";
const GOOD: Stats = { decisions: 60, agreement: 0.97, since: "2026-11-28T08:00:00.000Z", today: { calls: 12, spentUsd: 0.034 } }; // test-only

function run(args: string[], stats: Stats) {
  const [out, err, calls]: [string[], string[], HostCall[]] = [[], [], []];
  const deps: TriageDeps = {
    out: (t) => void out.push(t),
    err: (t) => void err.push(t),
    call: async (req) => {
      calls.push(req);
      if (stats === "down") throw new HostDownError("host not running");
      return stats;
    },
  };
  return runTriage(args, deps).then((code) => ({ code, out: out.join("\n"), err: err.join("\n"), calls }));
}

const mode = async () => smartSettings(await loadConfig()).settings.triage.mode;

describe("triage status", () => {
  test("shows mode, cap and shadow stats", async () => {
    const r = await run([], GOOD);
    expect(r.code).toBe(0);
    expect(r.out).toContain("triage shadow  daily cap 200 calls");
    expect(r.out).toContain("shadow decisions 60 since 2026-11-28T08:00:00.000Z, agreement 97%");
    expect(r.out).toContain("today 12 triage calls · $0.03");
    expect(r.out).toContain("auto is available");
    expect((await run([], { decisions: 1, agreement: 1, since: null })).out).not.toContain("today"); // an older host without it
  });

  test("a down host marks the stats unavailable", async () => {
    const r = await run([], "down");
    expect(r.code).toBe(0);
    expect(r.out).toContain("stats unavailable (host not running)");
  });

  test("--json carries eligibility and availability", async () => {
    expect(JSON.parse((await run(["--json"], GOOD)).out)).toMatchObject({ mode: "shadow", dailyCap: 200, available: true, stats: { decisions: 60, eligible: true, today: { calls: 12 } } });
    expect(JSON.parse((await run(["--json"], "down")).out)).toMatchObject({ available: false, stats: null });
  });
});

describe("triage mode", () => {
  test("off and shadow are written without asking the host", async () => {
    const r = await run(["mode", "off"], "down");
    expect(r.code).toBe(0);
    expect(r.calls).toEqual([]);
    expect(await mode()).toBe("off");
    await run(["mode", "shadow"], "down");
    expect(await mode()).toBe("shadow");
  });

  test("auto needs --yes", async () => {
    const r = await run(["mode", "auto"], GOOD);
    expect([r.code, r.err]).toEqual([1, expect.stringContaining("--yes")]);
    expect(await mode()).toBe("shadow");
  });

  test("auto is refused while the stats do not qualify", async () => {
    for (const s of [{ decisions: 10, agreement: 1, since: null }, { decisions: 80, agreement: 0.9, since: null }] as Stats[]) {
      const r = await run(["mode", "auto", "--yes"], s);
      expect([r.code, r.err]).toEqual([1, expect.stringContaining("triage mode auto refused")]);
    }
    expect(await mode()).toBe("shadow");
  });

  test("auto is refused with the host down", async () => {
    const r = await run(["mode", "auto", "--yes"], "down");
    expect([r.code, r.err]).toEqual([1, expect.stringContaining("host is not running")]);
    expect(await mode()).toBe("shadow");
  });

  test("auto is written once eligible and confirmed", async () => {
    const r = await run(["mode", "auto", "--yes"], GOOD);
    expect([r.code, r.out]).toEqual([0, "triage mode auto"]);
    expect(await mode()).toBe("auto");
  });

  test.each([[["mode"]], [["mode", "bogus"]], [["mode", "off", "x"]], [["bogus"]], [["--yes"]]])("bad usage %p", async (args) => {
    await expect(run(args, GOOD)).rejects.toBeInstanceOf(CliError);
  });
});
