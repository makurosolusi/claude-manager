// Test wiring for the session, control and reap code: the fake agent-browser, a fake profile store, a temp app home.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Caller } from "../../src/control/control.caller.ts";
import type { BrowserDeps } from "../../src/browser/browser.deps.ts";
import { setHolderCheck } from "../../src/browser/browser.profiles.ts";
import { writeFakeAb, type FakeAb } from "./fake.ab.helper";
import { homeDir } from "./fake.ab";
import { failOnLeak, recordedPids } from "./leak.guard";
import { runtimeDir } from "../../src/browser/browser.launch.ts";

export interface Rig {
  fake: FakeAb;
  deps: BrowserDeps;
  home: string;
  /** Owner ids passed to release(), in order. */
  released: string[];
  /** Live ids each sweepClones call got. */
  swept: string[][];
  /** Names given to acquireProfile; a name seen before is "busy" and comes back as a clone. */
  acquired: string[];
  stop(): void;
}

/** A caller as the CLI sees an agent session. */
export const caller = (id: string | null = "abcdef123456", managerAgent?: string): Caller => ({ agent: true, id, by: `manager:${id}`, ...(managerAgent ? { managerAgent } : {}) });

/** Points CLAUDE_MANAGER_HOME at a fresh temp dir and builds deps over the fake CLI; stop() undoes it. */
export function makeRig(over: Partial<BrowserDeps> = {}): Rig {
  // The holder check is module state in browser.profiles that realDeps() sets and bun shares across test files: start from the default (every holder live).
  setHolderCheck(null);
  const home = mkdtempSync(join(tmpdir(), "bsess-"));
  const saved = process.env.CLAUDE_MANAGER_HOME;
  process.env.CLAUDE_MANAGER_HOME = join(home, "app");
  const fake = writeFakeAb(join(home, "fake"));
  const released: string[] = [];
  const swept: string[][] = [];
  const acquired: string[] = [];
  const deps: BrowserDeps = {
    run: (argv, stdin) => fake.run(argv, undefined, stdin),
    profiles: {
      async acquireProfile(name, ownerId) {
        const busy = acquired.includes(name);
        acquired.push(name);
        const dir = join(home, "profiles", `${name}${busy ? `-${acquired.length}` : ""}`);
        mkdirSync(dir, { recursive: true });
        return { dir, clone: busy ? `${name}-1` : null, warning: busy ? "copy" : null, release: async () => void released.push(ownerId) };
      },
      sweepClones: (live) => void swept.push([...live]),
    },
    abHome: () => homeDir(fake.dir),
    psCommand: async (pid) => (await Bun.$`ps -o command= -p ${pid}`.nothrow().text()).trim(),
    kill: (pid) => process.kill(pid, "SIGTERM"),
    pidAlive: (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } },
    portOpen: async () => true,
    chrome: async () => null,
    totalMem: () => 64 * 1024 ** 3,
    now: Date.now,
    ...over,
  };
  return {
    fake, deps, home, released, swept, acquired,
    stop() {
      fake.stopAll();
      const pids = recordedPids(runtimeDir()); // before the env is restored: the runtime dir follows CLAUDE_MANAGER_HOME
      setHolderCheck(null);
      if (saved === undefined) delete process.env.CLAUDE_MANAGER_HOME; else process.env.CLAUDE_MANAGER_HOME = saved;
      try { failOnLeak(home, pids); } finally { rmSync(home, { recursive: true, force: true }); }
    },
  };
}
