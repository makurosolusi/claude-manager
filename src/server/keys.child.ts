import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { appDir } from "../app.paths.ts";
import { configPath, loadConfigSync, type Config } from "../config/config.store.ts";
import { isSupervised } from "../service/service.units.ts";
import { shortcutEntries } from "../shortcuts/shortcuts.config.ts";
import { OUTSIDE_ACTIONS, outsideKeys, type OutsideAction, type OutsideKey } from "../shortcuts/shortcuts.defaults.ts";
import type { KeysLine, KeysLineIn, KeysSay, OutsideRules, TakenKey } from "./keys.types.ts";

// Runs the Mac's key listener (its own program, native/keys) beside the installed dashboard and follows the user's settings.

/** Folder the compiled macOS binary embeds the key listener under (scripts/build.ts). */
export const KEYS_EMBED_DIR = "keys-program";
export const KEYS_FILES = ["keys", "version"];
/** The version names a folder, so nothing else is taken. */
const VERSION = /^[0-9a-f]{12}$/;

const POLL_MS = 2_000;
const RESTART_MS = 2_000;
const STABLE_MS = 60_000;
const KILL_MS = 1_000;
const MAX_LINE = 4096;
/** How long after giving up the listener is tried again. */
const GIVEN_UP_RETRY_MS = 10 * 60_000;

/** What the settings page is told about the keys heard in other apps (GET /api/shortcuts/outside). */
export interface OutsideKeysState {
  /** This dashboard is the one that hears keys, also while the setting is off. */
  works: boolean;
  /** Switched on, but the listener gave up. */
  failed: boolean;
  /** Keys that another app or macOS has, each with the key itself: a page that already shows a newer one must not blame that. */
  taken: TakenKey[];
}

/** The listener `startKeys` started in this process. */
let running: (() => OutsideKeysState) | null = null;

export const outsideKeysState = (): OutsideKeysState => running?.() ?? { works: false, failed: false, taken: [] };

export interface KeysProc {
  stdin: { write(data: string): number | Promise<number>; flush(): number | Promise<number>; end(): number | Promise<number> };
  stdout: ReadableStream<Uint8Array>;
  exited: Promise<number>;
  kill(): void;
}

export interface KeysDeps {
  platform: string;
  supervised: boolean;
  spawn: (cmd: string[]) => KeysProc;
  readConfig: () => Config;
  configFile: string;
  now: () => number;
  /** A one-shot timer; the result cancels it. */
  after: (ms: number, run: () => void) => () => void;
  /** Holds the key listener's files. */
  bundle: string;
  /** Gets one folder per version of the key listener. */
  folder: string;
  log: (line: string) => void;
}

export const spawnKeys = (cmd: string[]): KeysProc => Bun.spawn(cmd, { stdin: "pipe", stdout: "pipe", stderr: "ignore" });

const defaultDeps = (): KeysDeps => ({
  platform: process.platform,
  // The marker is inherited by every shell under the service; only launchd's own child may take the user's keys.
  supervised: isSupervised() && process.ppid === 1,
  spawn: spawnKeys,
  readConfig: loadConfigSync,
  configFile: configPath(),
  now: Date.now,
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
  bundle: Bun.isStandaloneExecutable ? join(import.meta.dir, KEYS_EMBED_DIR) : fileURLToPath(new URL("../../native/keys/bin", import.meta.url)),
  folder: join(appDir(), "keys"),
  log: (line) => console.warn(line),
});

const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** One line of the listener's output; null when it is not one of `KeysLineIn`, or when `keys` no longer has the key it calls taken. */
function parseLine(line: string, keys: readonly OutsideKey[]): KeysLineIn | null {
  let v: Record<string, unknown>;
  try {
    v = Object(JSON.parse(line));
  } catch {
    return null; // not JSON: ignored like any other unknown line
  }
  const id = OUTSIDE_ACTIONS.find((a) => a === v.id);
  switch (v.ev) {
    case "key": return id && typeof v.down === "boolean" ? { ev: "key", id, down: v.down } : null;
    case "taken": {
      const key = keys.find((k) => k.id === id && k.code === v.code && JSON.stringify(k.mods) === JSON.stringify(v.mods));
      return key && (v.why === "app" || v.why === "system") ? { ev: "taken", ...key, why: v.why } : null;
    }
    case "free": return id ? { ev: "free", id } : null;
    case "locked": return typeof v.locked === "boolean" ? { ev: "locked", locked: v.locked } : null;
    case "sign": return typeof v.on === "boolean" ? { ev: "sign", on: v.on } : null;
    case "stop": return { ev: "stop" };
    case "open": return { ev: "open" };
    default: return null;
  }
}

interface Run { proc: KeysProc; at: number; cancelKill?: () => void }

export function startKeys(rules: OutsideRules, deps: Partial<KeysDeps> = {}) {
  const platform = deps.platform ?? process.platform;
  if (platform !== "darwin" || !(deps.supervised ?? defaultDeps().supervised)) return { stop: () => {}, taken: () => [] };
  const d: KeysDeps = { ...defaultDeps(), ...deps };

  const taken = new Map<OutsideAction, TakenKey>();
  let stamp: string | undefined;
  let loggedUnread = false;
  let on = false;
  let keys: OutsideKey[] = [];
  let child: Run | null = null;
  let starting = false;
  let retried = false;
  let gaveUp = false;
  let loggedGiveUp = false;
  let stopped = false;
  let cancelPoll: (() => void) | undefined;
  let cancelRetry: (() => void) | undefined;

  const tell = (what: string, call: () => void) => {
    try {
      call();
    } catch (err) {
      d.log(`keys: ${what}: ${text(err)}`);
    }
  };

  // A write to a program that just died fails; its exit is what gets handled.
  const quiet = (write: () => number | Promise<number>) => {
    try {
      const done = write();
      if (done instanceof Promise) done.catch(() => {});
    } catch {
      // see above
    }
  };

  function send(run: Run, say: KeysSay) {
    if (child !== run) return;
    quiet(() => run.proc.stdin.write(`${JSON.stringify(say)}\n`));
    quiet(() => run.proc.stdin.flush());
  }

  function sendSet(run: Run) {
    taken.clear();
    send(run, { set: keys });
  }

  function take(run: Run, line: string) {
    const said = child === run ? parseLine(line, keys) : null;
    if (!said) return;
    if (said.ev === "free") {
      taken.delete(said.id);
      return;
    }
    if (said.ev !== "taken") return tell(`handle "${said.ev}"`, () => rules.event(said));
    const { ev, ...key } = said;
    taken.set(key.id, key);
    tell(`handle "${ev}"`, () => rules.event({ ev, id: key.id, why: key.why }));
  }

  async function read(run: Run) {
    const decoder = new TextDecoder();
    let buffer = "";
    let skipping = false; // inside a line that was too long
    for await (const chunk of run.proc.stdout) {
      const lines = (buffer + decoder.decode(chunk, { stream: true })).split("\n");
      buffer = lines.pop()!;
      for (const line of lines) {
        if (!skipping && line.length <= MAX_LINE) take(run, line);
        skipping = false;
      }
      if (buffer.length > MAX_LINE) {
        buffer = "";
        skipping = true;
      }
    }
  }

  function end() {
    const run = child;
    if (!run) return;
    child = null;
    taken.clear();
    quiet(() => run.proc.stdin.end());
    run.cancelKill = d.after(KILL_MS, () => run.proc.kill());
    tell("detach", () => rules.attach(null));
  }

  function exited(run: Run, code: number) {
    run.cancelKill?.();
    if (child !== run) return; // ended on purpose
    child = null;
    taken.clear();
    tell("detach", () => rules.attach(null));
    if (d.now() - run.at > STABLE_MS) retried = loggedGiveUp = false;
    if (retried) {
      giveUp(`keys: the key listener ended twice in a row (exit ${code}); tried again every 10 minutes`);
      return;
    }
    retried = true;
    if (!loggedGiveUp) d.log(`keys: the key listener ended by itself (exit ${code}); started again`);
    cancelRetry = d.after(RESTART_MS, () => {
      cancelRetry = undefined;
      void start();
    });
  }

  /** Waits a long while, then tries once more; only the first of a row of failures is logged. */
  function giveUp(line: string) {
    if (stopped || !on) return;
    gaveUp = true;
    if (!loggedGiveUp) d.log(line);
    loggedGiveUp = true;
    cancelRetry = d.after(GIVEN_UP_RETRY_MS, () => {
      cancelRetry = undefined;
      void start();
    });
  }

  /** Puts the key listener of this version in its folder. */
  async function install() {
    const bytes = await Bun.file(join(d.bundle, "keys")).bytes();
    const version = (await Bun.file(join(d.bundle, "version")).text()).trim();
    if (!VERSION.test(version)) throw new Error(`${join(d.bundle, "version")} does not hold 12 hex digits`);
    const dir = join(d.folder, version);
    const file = join(dir, "keys");
    if (!existsSync(file) || !readFileSync(file).equals(bytes)) {
      mkdirSync(dir, { recursive: true });
      const temp = join(dir, `keys.${process.pid}.tmp`);
      writeFileSync(temp, bytes);
      chmodSync(temp, 0o755);
      renameSync(temp, file);
    }
    return { file, version };
  }

  function removeOtherVersions(version: string) {
    try {
      for (const name of readdirSync(d.folder)) {
        if (name !== version) rmSync(join(d.folder, name), { recursive: true, force: true });
      }
    } catch (err) {
      d.log(`keys: remove old key listener versions in ${d.folder}: ${text(err)}`);
    }
  }

  async function start() {
    if (stopped || !on || child || starting || cancelRetry) return;
    starting = true;
    try {
      const { file, version } = await install();
      if (stopped || !on) return;
      const run: Run = { proc: d.spawn([file]), at: d.now() };
      child = run;
      gaveUp = false;
      run.proc.exited.then((code) => exited(run, code)).catch((err) => d.log(`keys: after the key listener's exit: ${text(err)}`));
      read(run).catch((err) => d.log(`keys: read from the key listener: ${text(err)}`));
      sendSet(run);
      const line: KeysLine = { sign: (sign) => send(run, { sign }) };
      tell("attach", () => rules.attach(line));
      removeOtherVersions(version);
    } catch (err) {
      giveUp(`keys: start the key listener: ${text(err)}`);
    } finally {
      starting = false;
    }
  }

  /** Reads the config again when its file changed; one that cannot be read keeps the last good values and is read again at every poll,
   *  since a repaired file can have the size and the time of the broken one. */
  function follow() {
    try {
      const info = statSync(d.configFile, { throwIfNoEntry: false });
      const now = info ? `${info.mtimeMs}:${info.size}` : "none";
      if (now === stamp) return;
      stamp = undefined; // until this reading worked
      const config = d.readConfig();
      const next = outsideKeys(shortcutEntries(config));
      stamp = now;
      loggedUnread = false;
      on = config.shortcutsOutside !== false;
      const changed = JSON.stringify(next) !== JSON.stringify(keys);
      keys = next;
      if (!on) {
        cancelRetry?.();
        cancelRetry = undefined;
        retried = gaveUp = loggedGiveUp = false;
        end();
      } else if (changed && child) sendSet(child);
    } catch (err) {
      if (!loggedUnread) d.log(`keys: read ${d.configFile}: ${text(err)}`);
      loggedUnread = true;
    }
  }

  function poll() {
    follow();
    void start();
    cancelPoll = d.after(POLL_MS, poll);
  }
  poll();
  const heldKeys = () => [...taken.values()];
  const state = (): OutsideKeysState => ({ works: true, failed: on && gaveUp, taken: heldKeys() });
  running = state;

  return {
    stop() {
      if (running === state) running = null;
      stopped = true;
      cancelPoll?.();
      cancelRetry?.();
      cancelRetry = undefined;
      end();
    },
    taken: heldKeys,
  };
}
