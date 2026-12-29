// `speechFetch`: like fetch, but an address of "This computer" goes to the speech engine, which is started when needed.
import { mkdirSync } from "node:fs";
import pkg from "../../../package.json" with { type: "json" };
import { ownGroup } from "../../machine/process.group.ts";
import { winProcess } from "../../machine/process.list.win.ts";
import { hookCommand } from "../../policy/policy.hook.ts";
import { withFileLock } from "../../storage/file.lock.ts";
import { pidAlive } from "../../storage/file.lock.owner.ts";
import { processCommandOf } from "../../system/proc.info.ts";
import { SpeechCallError } from "../speech.http.ts";
import { engineDir, engineLockPath, enginePath, readRecord, removeRecord, type EngineRecord } from "./local.state.ts";
import { untilAborted } from "./local.types.ts";

/** The address of "This computer". Never really called: the engine's port and token change with every start. */
export const LOCAL_BASE = "http://127.0.0.1/claude-manager-speech/v1";
const COMMAND = "speech-engine";
/** A new engine answers within this, and a running one its health check. */
const ANSWER_MS = 5_000;
const STARTS = 2;
const POLL_MS = 20;

export const isLocalBase = (url: string): boolean => url === LOCAL_BASE || url.startsWith(`${LOCAL_BASE}/`);

export type EngineState = { running: false } | { running: true; pid: number; version: string; since: string };

export interface SpeechClientDeps {
  version: string;
  /** How an engine is started; its command line names `speech-engine`. */
  argv(version: string): string[];
  answerMs: number;
}

const REAL: SpeechClientDeps = {
  version: pkg.version,
  argv(version) {
    const { command, args } = hookCommand(process.execPath, true, [COMMAND, version]);
    return [command, ...args];
  },
  answerMs: ANSWER_MS,
};

/** To the engine directly: a proxy set for this computer must never see the token. */
const direct = { proxy: false, timeout: false } as const;
const auth = (r: EngineRecord) => `Bearer ${r.token}`;

/** An engine of a newer program is used as it is, or two versions side by side would end each other's in turns. */
function newEnough(engine: string, mine: string): boolean {
  if (engine === mine) return true;
  try {
    return Bun.semver.order(engine, mine) > 0;
  } catch {
    return false; // no version at all
  }
}

/** Ends a process only when it is a speech engine: its pid may belong to another program by now. */
function killEngine(pid: number): void {
  if (pid === process.pid || !pidAlive(pid)) return;
  const command = process.platform === "win32" ? winProcess(pid, { fresh: true })?.command : processCommandOf(pid);
  if (command?.includes(COMMAND)) signal(pid, "SIGKILL");
}

function signal(pid: number, sig: NodeJS.Signals): void {
  try {
    process.kill(pid, sig);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw new Error(`cannot end the speech engine (pid ${pid}): ${(err as Error).message}`, { cause: err });
  }
}

export function createSpeechClient(deps: Partial<SpeechClientDeps> = {}) {
  const d: SpeechClientDeps = { ...REAL, ...deps };
  /** One start per app folder in this process; the lock file does the same between processes. */
  const starting = new Map<string, Promise<EngineRecord>>();

  /** True when the very engine of the record answers. */
  async function answers(r: EngineRecord): Promise<boolean> {
    if (!pidAlive(r.pid)) return false;
    try {
      const res = await fetch(`http://127.0.0.1:${r.port}/health`, { ...direct, headers: { authorization: auth(r) }, redirect: "manual", signal: AbortSignal.timeout(d.answerMs) });
      return res.ok && ((await res.json()) as { pid?: unknown } | null)?.pid === r.pid;
    } catch {
      return false; // refused, silent or no JSON: not our engine, whatever is there
    }
  }

  async function spawnOne(): Promise<EngineRecord | null> {
    const child = Bun.spawn(d.argv(d.version), { cwd: engineDir(), env: process.env, stdin: "ignore", stdout: "ignore", stderr: "ignore", ...ownGroup() });
    child.unref();
    const deadline = performance.now() + d.answerMs;
    while (performance.now() < deadline) {
      const r = readRecord();
      if (r?.pid === child.pid && (await answers(r))) return r;
      if (child.exitCode !== null || child.signalCode !== null) return null;
      await Bun.sleep(POLL_MS);
    }
    child.kill("SIGKILL");
    return null;
  }

  /** Under the lock: somebody else may have started one meanwhile; what does not serve is ended and replaced. */
  async function startLocked(): Promise<EngineRecord> {
    const old = readRecord();
    if (old && (await answers(old))) {
      if (newEnough(old.version, d.version)) return old;
      removeRecord();
      signal(old.pid, "SIGTERM"); // it finishes what it is at
    } else {
      if (old) killEngine(old.pid);
      removeRecord();
    }
    for (let i = 0; i < STARTS; i++) {
      const r = await spawnOne();
      if (r) return r;
    }
    throw new Error(`it did not answer after ${STARTS} starts`);
  }

  async function start(): Promise<EngineRecord> {
    try {
      mkdirSync(engineDir(), { recursive: true, mode: 0o700 });
      return await withFileLock(engineLockPath(), startLocked, { timeoutMs: d.answerMs * (STARTS + 2) });
    } catch (err) {
      throw new SpeechCallError("network", `the speech engine of this computer did not start: ${(err as Error).message}`);
    }
  }

  async function engine(): Promise<EngineRecord> {
    const r = readRecord();
    if (r && newEnough(r.version, d.version) && (await answers(r))) return r;
    const key = enginePath();
    let s = starting.get(key);
    if (!s) {
      s = start().finally(() => starting.delete(key));
      starting.set(key, s);
    }
    return s;
  }

  async function toEngine(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const req = new Request(input, init);
    const aborts = init?.signal ?? (input instanceof Request ? input.signal : null);
    aborts?.throwIfAborted();
    const headers = new Headers(req.headers); // before the body is read: Bun then forgets the form's content-type
    const body = req.body ? await req.arrayBuffer() : undefined; // whole, so that it can be sent twice
    for (let again = false; ; again = true) {
      const r = await untilAborted(engine(), aborts);
      headers.set("authorization", auth(r));
      try {
        return await fetch(`http://127.0.0.1:${r.port}/v1${req.url.slice(LOCAL_BASE.length)}`, { ...init, ...direct, method: req.method, headers, body, signal: aborts });
      } catch (err) {
        // The engine died or ended under the call: a new one gets it, once.
        if (again || aborts?.aborted) throw err;
      }
    }
  }

  const call = (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
    isLocalBase(input instanceof Request ? input.url : String(input)) ? toEngine(input, init) : fetch(input, init);

  return {
    /** Same signature as fetch. */
    speechFetch: Object.assign(call, { preconnect: fetch.preconnect }) as typeof fetch,
    /** Where live words come from, and the key; starts an engine when none runs. Both change with every start: ask for each session. */
    async liveAddress(): Promise<{ base: string; key: string }> {
      const r = await engine();
      return { base: `http://127.0.0.1:${r.port}/v1`, key: r.token };
    },
    /** Whether an engine runs right now; never starts one. */
    async engineState(): Promise<EngineState> {
      const r = readRecord();
      return r && (await answers(r)) ? { running: true, pid: r.pid, version: r.version, since: r.at } : { running: false };
    },
  };
}

export const { speechFetch, liveAddress, engineState } = createSpeechClient();
