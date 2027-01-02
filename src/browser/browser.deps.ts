import { totalmem } from "node:os";
import { callerOf } from "../control/control.caller.ts";
import type { PastStep, StepPlace } from "../host/owner.steps.ts";
import type { OrderedStep } from "../server/desktop.asked.ts";
import { processCommandOf } from "../system/proc.info.ts";
import { findChrome } from "./browser.chrome.ts";
import { runtimeDir } from "./browser.launch.ts";
import { acquireProfile, setHolderCheck, sweepClones } from "./browser.profiles.ts";
import { narrate } from "./browser.narrate.ts";
import { readSession } from "./browser.registry.ts";
import { realRunner, type Runner } from "./browser.runner.ts";
import type { ChromeInfo } from "./browser.types.ts";

/** What the session code needs from the profile store (browser.profiles.ts); a fake in tests. */
export interface ProfileApi {
  acquireProfile(name: string, ownerId: string): Promise<{ dir: string; clone: string | null; warning?: string | null; release(): Promise<void> | void }>;
  sweepClones(liveSessionIds: string[]): Promise<unknown> | unknown;
}

/** Everything outside this folder that the session, close and reap code touches, so tests can fake each of it. */
export interface BrowserDeps {
  run: Runner;
  profiles: ProfileApi;
  /** agent-browser's runtime folder (our AGENT_BROWSER_SOCKET_DIR): <session>.pid, .lock, .target. */
  abHome: () => string;
  /** The full command line of a pid, "" when it is gone. */
  psCommand: (pid: number) => Promise<string>;
  /** Signals one exact pid. */
  kill: (pid: number) => void;
  /** True when the process exists. */
  pidAlive: (pid: number) => boolean;
  /** True when something listens on this loopback port. */
  portOpen: (port: number) => Promise<boolean>;
  /** The Chrome to launch, null when none is installed (stealth off). */
  chrome: () => Promise<ChromeInfo | null>;
  totalMem: () => number;
  now: () => number;
  /** Speaks one step line to the owner when voice replies are on (browser.narrate.ts); absent = silent (tests). */
  narrate?: (line: string) => Promise<void>;
  /** Set by the browser_page tool: the owner asked for this step, so it is narrated on any session. */
  ownerAsked?: boolean;
  /** True when the owner's own messages ordered this step, so it needs no second yes (browser.ordered.ts); absent = every risky click is held. */
  ordered?: (step: OrderedStep) => Promise<boolean>;
  /** When his newest message came, null when there is none; absent = not known, and a question already open is not judged again. */
  lastSaid?: () => Promise<number | null>;
  /** Keeps a click that runs on his word for the chat's next questions; absent = nothing is kept. Throws when it cannot be written. */
  keep?: (chat: string, step: StepPlace & Pick<PastStep, "how">) => Promise<void>;
}

/** The command line of one pid via `ps`; "" when there is no such process. */
async function psCommand(pid: number): Promise<string> {
  return processCommandOf(pid) ?? "";
}

const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
};

const PORT_PROBE_MS = 1000;

async function portOpen(port: number): Promise<boolean> {
  const probe = Bun.connect({ hostname: "127.0.0.1", port, socket: { data() {} } }).then((s) => (s.end(), true), () => false);
  const timeout = new Promise<boolean>((r) => setTimeout(() => r(false), PORT_PROBE_MS));
  return Promise.race([probe, timeout]);
}

/**
 * The real wiring. Registers the registry-backed holder check with the profile store: a profile held by a session id
 * with no session file is free, so a crashed agent cannot keep it busy.
 */
export function realDeps(): BrowserDeps {
  setHolderCheck((ownerId) => readSession(ownerId) !== null);
  return {
    run: realRunner(),
    profiles: { acquireProfile, sweepClones },
    abHome: runtimeDir,
    psCommand,
    kill: (pid) => process.kill(pid, "SIGTERM"),
    pidAlive,
    portOpen,
    chrome: () => findChrome(),
    totalMem: totalmem,
    now: Date.now,
    narrate: (line) => narrate(line),
    ordered: async (step) => (await import("./browser.ordered.ts")).heOrdered(step, { id: callerOf().id, now: Date.now() }),
    lastSaid: async () => (await import("./browser.ordered.ts")).newestWord({ id: callerOf().id, now: Date.now() }),
    keep: async (chat, step) => (await import("./browser.ordered.ts")).keepStep(chat, step, Date.now()),
  };
}
