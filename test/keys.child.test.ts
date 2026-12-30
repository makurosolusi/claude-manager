import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { embedsHelper, writeKeysProgram } from "../scripts/build.ts";
import { outsideKeysState, spawnKeys, startKeys, type KeysDeps, type KeysProc } from "../src/server/keys.child.ts";
import type { KeysEvent, KeysLine, OutsideRules } from "../src/server/keys.types.ts";
import type { OutsideKey } from "../src/shortcuts/shortcuts.defaults.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();

const VERSION = "0123456789ab";
const OLD_VERSION = "ffffffffffff";

/** Lets file reads and stream reads finish. */
const settle = () => Bun.sleep(20);
/** For a long span of the fake clock, where `settle` after every poll would take seconds. */
const brief = () => Bun.sleep(1);

function fakeProc() {
  let out!: ReadableStreamDefaultController<Uint8Array>;
  let exit!: (code: number) => void;
  const p = {
    said: [] as string[],
    closed: false,
    killed: false,
    dead: false,
    stdout: new ReadableStream<Uint8Array>({ start: (c) => void (out = c) }),
    exited: new Promise<number>((r) => (exit = r)),
    stdin: {
      write: (s: string) => {
        if (p.dead) throw new Error("EPIPE");
        p.said.push(s);
        return s.length;
      },
      flush: () => (p.dead ? Promise.reject(new Error("EPIPE")) : 0),
      end: () => {
        p.closed = true;
        return 0;
      },
    },
    kill: () => {
      p.killed = true;
      p.die();
    },
    print: (s: string) => out.enqueue(new TextEncoder().encode(s)),
    die: (code = 0) => {
      p.dead = true;
      exit(code);
    },
  };
  return p;
}

function world(over: Partial<KeysDeps> = {}) {
  const bundle = join(home.home, "bundle"), folder = join(home.app, "keys"), configFile = join(home.app, "config.json");
  mkdirSync(bundle, { recursive: true });
  mkdirSync(home.app, { recursive: true });
  for (const [name, data] of [["keys", "fake keys"], ["version", `${VERSION}\n`]] as const) writeFileSync(join(bundle, name), data);
  let time = 1_000;
  let timers: { at: number; run: () => void }[] = [];
  const procs: ReturnType<typeof fakeProc>[] = [];
  const spawned: string[][] = [], logs: string[] = [], events: KeysEvent[] = [], attached: (KeysLine | null)[] = [];
  const rules: OutsideRules = { attach: (l) => void attached.push(l), event: (e) => void events.push(e) };
  const deps: Partial<KeysDeps> = {
    platform: "darwin",
    supervised: true,
    bundle,
    folder,
    configFile,
    now: () => time,
    after: (ms, run) => {
      const timer = { at: time + ms, run };
      timers.push(timer);
      return () => void (timers = timers.filter((t) => t !== timer));
    },
    spawn: (cmd): KeysProc => {
      spawned.push(cmd);
      const p = fakeProc();
      procs.push(p);
      return p;
    },
    log: (line) => void logs.push(line),
    ...over,
  };
  /** Runs every timer that falls due, in order; `wait` follows each. */
  const pass = async (ms: number, wait = settle) => {
    const until = time + ms;
    for (;;) {
      await wait();
      const next = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      timers = timers.filter((t) => t !== next);
      time = next.at;
      next.run();
    }
    time = until;
  };
  const config = (value: object | string) => writeFileSync(configFile, typeof value === "string" ? value : JSON.stringify(value));
  return { bundle, folder, deps, rules, procs, spawned, logs, events, attached, pass, config, pending: () => timers.length };
}

const DICTATE: OutsideKey = { id: "dictate", code: "KeyV", mods: ["ctrl", "alt"] };
const REPLIES: OutsideKey = { id: "replies", code: "KeyS", mods: ["ctrl", "alt", "shift"] };
/** What the program prints about a refused key. */
const takenLine = (key: OutsideKey, why: "app" | "system" = "app") => `${JSON.stringify({ ev: "taken", ...key, why })}\n`;

const setOf = (line: string) => (JSON.parse(line) as { set: { id: string; code: string; mods: string[] }[] }).set;

test("another system, or a copy that is not the service, does nothing", async () => {
  for (const over of [{ platform: "linux" }, { supervised: false }]) {
    const w = world(over);
    const keys = startKeys(w.rules, w.deps);
    await w.pass(10_000);
    expect(w.spawned).toEqual([]);
    expect(w.pending()).toBe(0);
    expect(existsSync(w.folder)).toBe(false);
    expect(keys.taken()).toEqual([]);
    expect(outsideKeysState()).toEqual({ works: false, failed: false, taken: [] });
    keys.stop();
  }
});

test("the state says it hears keys, also while switched off, and what is taken", async () => {
  const w = world();
  const keys = startKeys(w.rules, w.deps);
  await settle();
  w.procs[0]!.print(takenLine(DICTATE, "system"));
  await settle();
  expect(outsideKeysState()).toEqual({ works: true, failed: false, taken: [{ ...DICTATE, why: "system" }] });
  w.config({ shortcutsOutside: false });
  await w.pass(2_000);
  expect(outsideKeysState()).toEqual({ works: true, failed: false, taken: [] });
  keys.stop();
  expect(outsideKeysState()).toEqual({ works: false, failed: false, taken: [] });
});

test("a freed key is no longer taken, the other one stays, and the rules hear nothing of it", async () => {
  const w = world();
  const keys = startKeys(w.rules, w.deps);
  await settle();
  w.procs[0]!.print(takenLine(DICTATE) + takenLine(REPLIES) + takenLine(REPLIES, "system"));
  await settle();
  expect(outsideKeysState().taken).toEqual([{ ...DICTATE, why: "app" }, { ...REPLIES, why: "system" }]);
  const told = w.events.length;
  expect(w.events[0]).toEqual({ ev: "taken", id: "dictate", why: "app" });
  w.procs[0]!.print('{"ev":"free","id":"dictate"}\n{"ev":"free","id":"search"}\n{"ev":"free"}\n');
  await settle();
  expect(outsideKeysState().taken).toEqual([{ ...REPLIES, why: "system" }]);
  expect(w.events).toHaveLength(told);
  w.procs[0]!.die();
  await settle();
  expect(outsideKeysState().taken).toEqual([]);
  keys.stop();
});

test("a refusal of the old key that arrives after a change is not put on the new key", async () => {
  const w = world();
  const keys = startKeys(w.rules, w.deps);
  await settle();
  w.config({ shortcuts: ["dictate=Alt+Shift+KeyD"] });
  await w.pass(2_000);
  w.procs[0]!.print(takenLine(DICTATE) + takenLine(REPLIES));
  await settle();
  expect(keys.taken()).toEqual([{ ...REPLIES, why: "app" }]);
  keys.stop();
});

test("after giving up it tries again every 10 minutes, logs once, and a start clears the failure", async () => {
  const w = world();
  const version = join(w.bundle, "version");
  writeFileSync(version, "spoiled");
  const keys = startKeys(w.rules, w.deps);
  await w.pass(1_000);
  expect(outsideKeysState().failed).toBe(true);
  await w.pass(20 * 60_000, brief);
  expect(w.logs).toHaveLength(1);
  writeFileSync(version, VERSION);
  await w.pass(10 * 60_000, brief);
  await settle();
  expect(w.spawned).toHaveLength(1);
  expect(outsideKeysState().failed).toBe(false);
  keys.stop();
  expect(w.pending()).toBeLessThanOrEqual(1); // only the kill of the ended program
});

test("a program that ends again after a later try is not logged again; switching off drops the retry", async () => {
  const w = world();
  const keys = startKeys(w.rules, w.deps);
  await settle();
  w.procs[0]!.die();
  await w.pass(2_000);
  w.procs[1]!.die();
  await w.pass(10 * 60_000, brief);
  await settle();
  expect(w.spawned).toHaveLength(3);
  w.procs[2]!.die();
  await w.pass(1_000);
  expect(outsideKeysState().failed).toBe(true);
  expect(w.logs).toHaveLength(2); // the first end and the give-up line
  w.config({ shortcutsOutside: false });
  await w.pass(30 * 60_000, brief);
  expect(outsideKeysState().failed).toBe(false);
  expect(w.spawned).toHaveLength(3);
  expect(w.pending()).toBe(1); // the config poll
  keys.stop();
});

test("a test run is never taken for the service, even with its marker inherited", async () => {
  const before = process.env.CLAUDE_MANAGER_SUPERVISED;
  process.env.CLAUDE_MANAGER_SUPERVISED = "1";
  const w = world();
  const { supervised: _, ...deps } = w.deps;
  try {
    startKeys({ attach() {}, event() {} }, deps).stop();
    await settle();
    expect(w.spawned).toEqual([]);
    expect(existsSync(w.folder)).toBe(false);
  } finally {
    if (before === undefined) delete process.env.CLAUDE_MANAGER_SUPERVISED;
    else process.env.CLAUDE_MANAGER_SUPERVISED = before;
  }
});

test("starts the key listener of this version with four keys and drops older versions", async () => {
  const w = world();
  mkdirSync(join(w.folder, OLD_VERSION), { recursive: true });
  const keys = startKeys(w.rules, w.deps);
  await settle();
  const file = join(w.folder, VERSION, "keys");
  expect(w.spawned).toEqual([[file]]);
  expect(statSync(file).mode & 0o777).toBe(0o755);
  expect(readdirSync(w.folder)).toEqual([VERSION]);
  expect(readdirSync(join(w.folder, VERSION))).toEqual(["keys"]);
  expect(w.procs[0]!.said).toHaveLength(1);
  expect(w.procs[0]!.said[0]!.endsWith("\n")).toBe(true);
  expect(setOf(w.procs[0]!.said[0]!).map((k) => k.id)).toEqual(["dictate", "conversation", "endConversation", "replies"]);
  w.attached[0]!.sign({ kind: "on", text: "0:01" });
  expect(w.procs[0]!.said[1]).toBe('{"sign":{"kind":"on","text":"0:01"}}\n');
  keys.stop();
});

test("a changed key is sent to the same program and clears what was taken", async () => {
  const w = world();
  const keys = startKeys(w.rules, w.deps);
  await settle();
  w.procs[0]!.print(takenLine(DICTATE));
  await settle();
  expect(keys.taken()).toEqual([{ ...DICTATE, why: "app" }]);
  w.config({ shortcuts: ["dictate=Alt+Shift+KeyD"] });
  await w.pass(2_000);
  expect(w.spawned).toHaveLength(1);
  expect(setOf(w.procs[0]!.said[1]!)[0]).toEqual({ id: "dictate", code: "KeyD", mods: ["ctrl", "alt", "shift"] });
  expect(keys.taken()).toEqual([]);
  // A file that cannot be read changes nothing.
  w.config("{ broken");
  await w.pass(4_000);
  expect(w.procs[0]!.said).toHaveLength(2);
  expect(w.procs[0]!.closed).toBe(false);
  expect(w.logs).toHaveLength(1);
  keys.stop();
});

test("a broken config is read again at every poll, also when the repaired file has the same size and time", async () => {
  const w = world();
  const off = JSON.stringify({ shortcutsOutside: false }), at = new Date(1_700_000_000_000);
  const put = (text: string) => { w.config(text); utimesSync(join(home.app, "config.json"), at, at); };
  const keys = startKeys(w.rules, w.deps);
  await settle();
  const broken = "{".padEnd(off.length, "x");
  put(broken);
  await w.pass(6_000);
  expect(w.procs[0]!.closed).toBe(false);
  expect(w.logs).toHaveLength(1);
  expect(w.logs[0]).toContain("config.json");
  put(off);
  await w.pass(2_000);
  expect(w.procs[0]!.closed).toBe(true);
  expect(w.logs).toHaveLength(1);
  put(`${broken}x`); // broken anew after it worked: said again
  await w.pass(4_000);
  expect(w.logs).toHaveLength(2);
  keys.stop();
});

test("switching off ends the program and on starts it again", async () => {
  const w = world();
  const keys = startKeys(w.rules, w.deps);
  await settle();
  w.config({ shortcutsOutside: false });
  await w.pass(2_000);
  expect(w.procs[0]!.closed).toBe(true);
  expect(w.attached.at(-1)).toBeNull();
  expect(w.procs[0]!.killed).toBe(false);
  await w.pass(1_000);
  expect(w.procs[0]!.killed).toBe(true);
  w.config({ shortcutsOutside: true });
  await w.pass(2_000);
  expect(w.spawned).toHaveLength(2);
  expect(w.attached.at(-1)).not.toBeNull();
  keys.stop();
  await settle();
  expect(w.logs).toEqual([]); // both ends were asked for
});

test("a program that keeps ending is started twice, then left alone until off and on", async () => {
  const w = world();
  const keys = startKeys(w.rules, w.deps);
  await settle();
  w.procs[0]!.die();
  await w.pass(2_000);
  expect(w.spawned).toHaveLength(2);
  w.procs[1]!.die(9);
  await w.pass(60_000);
  expect(w.spawned).toHaveLength(2);
  expect(w.logs).toEqual([expect.stringContaining("(exit 0)"), expect.stringMatching(/twice in a row \(exit 9\)/)]);
  expect(w.attached.at(-1)).toBeNull();
  w.config({ shortcutsOutside: false });
  await w.pass(2_000);
  w.config({ shortcutsOutside: true });
  await w.pass(2_000);
  expect(w.spawned).toHaveLength(3);
  keys.stop();
});

test("a long run starts the count over: started again each time, each end logged with its code", async () => {
  const w = world();
  const keys = startKeys(w.rules, w.deps);
  await settle();
  for (const code of [5, 6, 7]) {
    await w.pass(5 * 60_000, brief);
    w.procs.at(-1)!.die(code);
    await w.pass(2_000);
  }
  await settle();
  expect(w.spawned).toHaveLength(4);
  expect(w.logs).toEqual([5, 6, 7].map((code) => expect.stringContaining(`(exit ${code})`)));
  expect(outsideKeysState().failed).toBe(false);
  keys.stop();
});

test("reads lines in pieces and ignores what is not an event", async () => {
  const w = world();
  const keys = startKeys(w.rules, w.deps);
  await settle();
  const p = w.procs[0]!;
  p.print('{"ev":"key","id":"dic');
  await settle();
  p.print('tate","down":true}\n');
  p.print('rubbish\nnull\n[]\n{"ev":"key","id":"search","down":true}\n{"ev":"key","id":"dictate"}\n{"ev":"taken","id":"replies"}\n{"ev":"nope"}\n');
  p.print(`{"ev":"stop","pad":"${"x".repeat(5000)}`);
  await settle();
  p.print('"}\n{"ev":"open"}\n');
  await settle();
  expect(w.events).toEqual([{ ev: "key", id: "dictate", down: true }, { ev: "open" }]);
  keys.stop();
});

test("a good copy is not written again; one of the same size with other bytes is, before it is started", async () => {
  const spawnedWith: string[] = [];
  const w = world({ spawn: ([file]) => (spawnedWith.push(readFileSync(file!, "utf8")), fakeProc()) });
  const file = join(w.folder, VERSION, "keys");
  mkdirSync(join(w.folder, VERSION), { recursive: true });
  for (const [there, kept] of [["fake keys", true], ["FAKE KEYS", false]] as const) {
    writeFileSync(file, there);
    const { ino } = statSync(file);
    const keys = startKeys(w.rules, w.deps);
    await settle();
    keys.stop();
    expect(spawnedWith.splice(0)).toEqual(["fake keys"]);
    expect(statSync(file).ino === ino).toBe(kept); // a new copy is a new file
  }
  expect(statSync(file).mode & 0o777).toBe(0o755);
});

test("a missing file or a version that is no version logs once and writes nothing", async () => {
  const breaks: ((bundle: string) => void)[] = [
    (b) => rmSync(join(b, "keys")),
    (b) => rmSync(join(b, "version")),
    ...["../x", "", "0123456789abc", "0123456789AB"].map((v) => (b: string) => writeFileSync(join(b, "version"), v)),
  ];
  for (const spoil of breaks) {
    const w = world();
    spoil(w.bundle);
    const keys = startKeys(w.rules, w.deps);
    await w.pass(10_000);
    expect(w.spawned).toEqual([]);
    expect(w.logs).toHaveLength(1);
    expect(w.logs[0]).toContain("keys: start the key listener:");
    expect(w.logs[0]).toContain(w.bundle);
    expect(existsSync(w.folder)).toBe(false);
    expect(existsSync(join(w.folder, "..", "x"))).toBe(false);
    keys.stop();
  }
});

test("only macOS builds take the key listener, and a missing file stops them", async () => {
  expect(embedsHelper("bun-darwin-x64", "linux")).toBe(true);
  expect(embedsHelper("bun-linux-x64", "darwin")).toBe(false);
  expect(embedsHelper("bun-windows-x64", "darwin")).toBe(false);
  const { bundle } = world();
  const out = join(home.home, "out");
  await writeKeysProgram(out, bundle);
  expect(readdirSync(out).sort()).toEqual(["keys", "version"]);
  expect(readFileSync(join(out, "keys"), "utf8")).toBe("fake keys");
  const empty = join(home.home, "none");
  await expect(writeKeysProgram(out, empty)).rejects.toThrow(`the key listener is missing keys, version in ${empty}; build it on a Mac with "bun run build:keys"`);
});

test("stop during a start leaves no program and no timer", async () => {
  const early = world();
  startKeys(early.rules, early.deps).stop();
  await settle();
  expect(early.spawned).toEqual([]);
  expect(early.pending()).toBe(0);

  const w = world();
  const keys = startKeys(w.rules, w.deps);
  await settle();
  keys.stop();
  expect(w.procs[0]!.closed).toBe(true);
  w.procs[0]!.print('{"ev":"open"}\n');
  await w.pass(10_000);
  expect(w.events).toEqual([]);
  expect(w.procs[0]!.killed).toBe(true);
  expect(w.spawned).toHaveLength(1);
  expect(w.pending()).toBe(0);
});

test("writing to a program that just died is harmless", async () => {
  const w = world();
  const keys = startKeys(w.rules, w.deps);
  await settle();
  w.procs[0]!.dead = true;
  expect(() => w.attached[0]!.sign({ kind: "off" })).not.toThrow();
  await settle();
  keys.stop();
});

test("talks to a real child over its pipes and ends it by closing its input", async () => {
  const script = `for await (const line of console) console.log(JSON.stringify({ ev: "sign", on: line.includes('"set"') }));`;
  let proc!: KeysProc;
  const { promise, resolve } = Promise.withResolvers<KeysEvent>();
  const w = world({ spawn: () => (proc = spawnKeys([process.execPath, "-e", script])) });
  const keys = startKeys({ attach: () => {}, event: resolve }, w.deps);
  try {
    expect(await promise).toEqual({ ev: "sign", on: true });
  } finally {
    keys.stop();
  }
  expect(await proc.exited).toBe(0);
  expect(w.pending()).toBe(0);
});
