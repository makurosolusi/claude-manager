import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import pkg from "../package.json" with { type: "json" };
import { addressRefused, type GuardDeps, startCrashGuard } from "../src/commands/dashboard.crash.ts";
import { previousInfoPath } from "../src/install/previous.binary.ts";
import { serveDashboard } from "../src/server/dashboard.serve.ts";
import { forgetStop, isStoppedOnPurpose, serviceOp } from "../src/service/service.manager.ts";
import { plistPath } from "../src/service/service.units.ts";
import { fakeDeps } from "./service.fake.ts";
import { crashVerdict, type CrashFacts, markEnd, readStarts, recordStart, startsPath, writeStarts } from "../src/update/update.crash.ts";
import { type RunDeps, updateInstallable } from "../src/update/update.run.ts";
import type { UpdateRunState } from "../src/update/update.progress.ts";

import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const NOW = Date.UTC(2026, 11, 30, 12);
const MIN = 60_000;
const HOUR = 60 * MIN;
const EARLIER = "0.0.1";
const liveAt = (ago: number) => new Date(NOW - ago).toISOString();

const facts = (over: Partial<CrashFacts> = {}): CrashFacts => ({ version: pkg.version, live: { version: pkg.version, at: liveAt(HOUR) }, previous: { version: EARLIER }, lastRun: null, ...over });
/** Three starts that never said how they ended, then this one. */
const fourStarts = () => {
  for (const at of [NOW - 5 * MIN, NOW - 4 * MIN, NOW - 2 * MIN, NOW]) recordStart(pkg.version, at);
  return readStarts();
};

describe("crashVerdict", () => {
  test("the 4th start after three silent ends, live 1 h, an earlier one: go back", () => {
    expect(crashVerdict(fourStarts(), facts(), NOW)).toBe(true);
  });

  test("not when tried, old, without an earlier one, or too few or too spread starts", () => {
    const s = fourStarts();
    expect(crashVerdict({ ...s, tried: `${pkg.version}@${liveAt(HOUR)}` }, facts(), NOW)).toBe(false);
    expect(crashVerdict(s, facts({ live: { version: pkg.version, at: liveAt(72 * HOUR) } }), NOW)).toBe(false);
    expect(crashVerdict(s, facts({ live: { version: "0.0.2", at: liveAt(HOUR) } }), NOW)).toBe(false);
    expect(crashVerdict(s, facts({ live: undefined }), NOW)).toBe(false);
    expect(crashVerdict(s, facts({ previous: undefined }), NOW)).toBe(false);
    expect(crashVerdict(s, facts({ previous: { version: "999.0.0" } }), NOW)).toBe(false);
    expect(crashVerdict({ ...s, starts: s.starts.slice(1) }, facts(), NOW)).toBe(false);
    expect(crashVerdict(s, facts(), NOW + 6 * MIN)).toBe(false);
  });

  test("not when one of the three got steady or ended on purpose", () => {
    for (const end of ["steady", "purpose"] as const) {
      writeStarts({ version: "", starts: [] });
      fourStarts();
      markEnd(NOW - 4 * MIN, end);
      expect(crashVerdict(readStarts(), facts(), NOW)).toBe(false);
    }
  });

  test("a going back that failed is not repeated, although the version went live anew", () => {
    const s = { ...fourStarts(), tried: `${pkg.version}@${liveAt(2 * HOUR)}` };
    const lastRun = { kind: "back" as const, from: pkg.version, phase: "rolled-back" as const };
    expect(crashVerdict(s, facts({ lastRun }), NOW)).toBe(false);
    expect(crashVerdict(s, facts(), NOW)).toBe(true);
  });
});

describe("the starts file", () => {
  test("keeps ten, begins anew for another version or a damaged file", () => {
    for (let i = 0; i < 12; i++) recordStart("1.0.0", i);
    expect(readStarts().starts).toHaveLength(10);
    expect(recordStart("1.0.1", 99).starts).toEqual([{ at: 99 }]);
    for (const damaged of ["{", "null", '{"version":"1","starts":[null]}']) {
      writeFileSync(startsPath(), damaged);
      expect(readStarts()).toEqual({ version: "", starts: [] });
      expect(recordStart("1.0.1", 5).starts).toEqual([{ at: 5 }]);
    }
  });

  test("purpose is not turned back into steady", () => {
    recordStart("1.0.0", 1);
    markEnd(1, "purpose");
    markEnd(1, "steady");
    expect(readStarts().starts).toEqual([{ at: 1, end: "purpose" }]);
  });
});

/** A temp home where this version went live an hour ago, with an earlier one recorded and three silent starts behind it. */
function crashing(over: Partial<RunDeps> = {}) {
  const put = (path: string, value: unknown) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(value));
  };
  put(join(ctx.app, "bin", "live.json"), { version: pkg.version, at: liveAt(HOUR) });
  put(previousInfoPath(), { version: EARLIER, sha256: null, keptAt: liveAt(HOUR), data: {} });
  for (const at of [NOW - 5 * MIN, NOW - 4 * MIN, NOW - 2 * MIN]) recordStart(pkg.version, at);
  const spawned: string[][] = [];
  let run: UpdateRunState | null = null;
  const deps: RunDeps = {
    installable: (opts) => updateInstallable({ ...opts, execPath: "/opt/cm" }), // the real check, asked about an installed program
    lockHeld: async () => false, spawn: async (argv) => (spawned.push(argv), 4242),
    read: () => run, write: (s) => void (run = s), alive: () => true, supervised: true, exit: () => {}, markByHand: () => {},
    every: () => () => {}, execPath: "/opt/cm", ...over,
  };
  let t = NOW;
  let polls = 0;
  let endsAfter = 3;
  const guard: GuardDeps = {
    supervised: true, run: () => deps, now: () => t, steadyAfterMs: 5, forgetStop,
    sleep: async (ms) => {
      t += ms;
      if (++polls === endsAfter && run) run = { ...run, phase: "failed", step: "Nothing was changed", error: "test" };
    },
  };
  return { guard, spawned, state: () => run, polls: () => polls, heldMs: () => t - NOW, neverEnds: () => void (endsAfter = -1) };
}

const at = { bind: undefined, port: 5757 };
/** One start of the dashboard, up to where the database would open. */
async function start(d: GuardDeps, readOnly = false) {
  const guard = startCrashGuard(readOnly, d);
  await guard.goBackIfCrashing(at);
  return guard;
}

/** The guard installs process listeners; the test process must not keep them. */
async function withListeners(fn: () => Promise<void>) {
  const events = ["exit", "SIGINT", "SIGTERM", "SIGHUP"] as const;
  const before = new Map(events.map((e) => [e, process.listeners(e as "exit")]));
  try {
    await fn();
  } finally {
    for (const e of events) for (const l of process.listeners(e as "exit")) if (!before.get(e)!.includes(l)) process.off(e, l);
  }
}

describe("startCrashGuard", () => {
  test("a supervised start ends an earlier stop, so its own restart is not taken for one", () =>
    withListeners(async () => {
      mkdirSync(dirname(plistPath()), { recursive: true });
      writeFileSync(plistPath(), "unit");
      const { deps } = fakeDeps(); // its status says: not running
      const { guard } = crashing();
      await serviceOp("stop", at.port, deps);
      startCrashGuard(true, guard);
      startCrashGuard(false, { ...guard, supervised: false });
      expect(await isStoppedOnPurpose(deps)).toBe(true);
      startCrashGuard(false, guard); // the next login
      expect(await isStoppedOnPurpose(deps)).toBe(false);
    }));

  test("goes back once: --go-back --crashed, tried written, not again", () =>
    withListeners(async () => {
      const c = crashing();
      await start(c.guard);
      expect(c.spawned).toHaveLength(1);
      expect(c.polls()).toBe(3); // held still until the run ended
      expect(c.spawned[0]).toEqual(["/opt/cm", "update", "--progress-file", expect.any(String), "--go-back", "--crashed", "--await-dashboard", "--probe-url", "http://127.0.0.1:5757"]);
      expect(c.state()).toMatchObject({ kind: "back", crashed: true });
      expect(readStarts().tried).toBe(`${pkg.version}@${liveAt(HOUR)}`);
      await start(c.guard);
      expect(c.spawned).toHaveLength(1);
    }));

  test("sleep mode stops an asked-for run, not a crash run", () =>
    withListeners(async () => {
      const c = crashing();
      const sleep = { until: new Date(Date.now() + HOUR).toISOString() };
      writeFileSync(join(ctx.app, "config.json"), JSON.stringify({ policy: { enabled: true, protect: "standard", scope: "user", sleep } }));
      expect((await updateInstallable({ execPath: "/opt/cm" })).why).toContain("sleep mode is on"); // the check is real
      await start(c.guard);
      expect(c.spawned).toHaveLength(1);
    }));

  test("a helper that never ends: started anyway after 10 min, not held for ever", () =>
    withListeners(async () => {
      const c = crashing();
      c.neverEnds();
      await start(c.guard);
      expect(c.heldMs()).toBe(10 * MIN);
    }));

  test("while another run is at work nothing starts and the try is kept", () =>
    withListeners(async () => {
      const c = crashing({ lockHeld: async () => true });
      await start(c.guard);
      expect(c.spawned).toHaveLength(0);
      expect(readStarts().tried).toBeUndefined();
    }));

  test("a run that could not start never stops the start, and is tried again", () =>
    withListeners(async () => {
      const c = crashing({ spawn: () => { throw new Error("no spawn"); } });
      await start(c.guard);
      expect(c.polls()).toBe(0);
      expect(readStarts().tried).toBeUndefined();
    }));

  test("a read-only dashboard and one started by hand record nothing", () =>
    withListeners(async () => {
      const c = crashing();
      writeStarts({ version: "", starts: [] });
      await start(c.guard, true);
      await start({ ...c.guard, supervised: false });
      expect(readStarts().starts).toEqual([]);
      expect(c.spawned).toHaveLength(0);
    }));

  test("steady after the wait; a taken port or a reverted address is on purpose", () =>
    withListeners(async () => {
      const c = crashing();
      writeStarts({ version: "", starts: [] });
      const guard = await start(c.guard);
      await Bun.sleep(30);
      expect(readStarts().starts.at(-1)!.end).toBe("steady");
      const server = Bun.serve({ port: 0, hostname: "127.0.0.1", reusePort: false, fetch: () => new Response() });
      try {
        let taken: unknown;
        try {
          serveDashboard({ hostname: "127.0.0.1", port: server.port!, fetch: () => new Response(), websocket: { message() {} } as never });
        } catch (err) {
          taken = err;
        }
        expect(addressRefused(taken)).toBe(true);
        guard.startFailed(taken, false);
        expect(readStarts().starts.at(-1)!.end).toBe("purpose");
      } finally {
        await server.stop(true);
      }
      expect(addressRefused(Object.assign(new Error("x"), { cause: { code: "EADDRNOTAVAIL" } }))).toBe(true);
      expect(addressRefused(new Error("database is malformed"))).toBe(false);
    }));
});

// A real child in the temp home: the exit code or signal its supervisor sees must be what it was without the guard.
const CHILD = `
import { startCrashGuard } from ${JSON.stringify(join(import.meta.dir, "../src/commands/dashboard.crash.ts"))};
const how = process.argv[2];
if (how === "own") process.once("SIGINT", () => process.exit(0));
if (how !== "plain") startCrashGuard(false, { supervised: true, run: () => { throw new Error("unused"); }, now: Date.now, sleep: Bun.sleep, steadyAfterMs: 60_000, forgetStop: () => {} });
if (how.startsWith("exit")) process.exit(Number(how.slice(4)));
console.log("ready");
setInterval(() => {}, 1000);
`;

async function child(how: string, signal?: NodeJS.Signals) {
  const script = join(ctx.home, "child.ts");
  writeFileSync(script, CHILD);
  writeStarts({ version: "", starts: [] });
  const proc = Bun.spawn([process.execPath, script, how], { stdout: "pipe", stderr: "inherit", env: process.env, timeout: 10_000 });
  if (signal) {
    await proc.stdout.getReader().read();
    proc.kill(signal);
  }
  await proc.exited;
  return { code: proc.exitCode, signal: proc.signalCode, end: readStarts().starts.at(-1)?.end };
}

describe.skipIf(process.platform === "win32")("how the process ends", () => {
  test("a stop signal marks on purpose and kills as before", async () => {
    for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) expect(await child("wait", signal)).toEqual({ code: null, signal, end: "purpose" });
  });

  test("a handler of the dashboard's own keeps deciding", async () => {
    expect(await child("own", "SIGINT")).toEqual({ code: 0, signal: null, end: "purpose" });
  });

  test("exit 0 and 75 are on purpose, 1 and SIGKILL are not", async () => {
    for (const code of [0, 75]) expect(await child(`exit${code}`)).toEqual({ code, signal: null, end: "purpose" });
    expect(await child("exit1")).toEqual({ code: 1, signal: null, end: undefined });
    expect((await child("wait", "SIGKILL")).end).toBeUndefined();
  });
});
