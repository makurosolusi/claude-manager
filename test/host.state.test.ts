import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { FATAL_EXCEPTIONS, FATAL_WINDOW_MS, guardProcess } from "../src/commands/host.command.ts";
import { assertTestWriteSafe } from "../src/app.paths.ts";
import { ensureHostDir, hostLogPath, hostStartsPath, hostStatePath } from "../src/host/host.paths.ts";
import { emptyState, flushState, hostLog, LOG_ROTATE_BYTES, loadBootState, loadState, loadStateOrRecover, readStarts, saveState, saveStateDebounced } from "../src/host/host.state.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { readWork } from "../src/work/work.log.ts";
import { installProblemLog } from "../src/work/work.problems.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
// Scoped per test: a file-level spy stayed on console.error for the rest of the run, swallowing and keeping other files' calls.
let errSpy: ReturnType<typeof spyOn<Console, "error">>;
beforeEach(() => { errSpy = spyOn(console, "error"); });
afterEach(() => errSpy.mockRestore());

describe("hostLog", () => {
  test("an unwritable log never throws: the line goes to stderr and is dropped", () => {
    errSpy.mockImplementation(() => undefined);
    mkdirSync(hostLogPath(), { recursive: true }); // a directory where the file should be
    expect(() => hostLog("boom while saving")).not.toThrow();
    expect(String(errSpy.mock.calls[0]?.[0])).toContain("dropped:");
    expect(String(errSpy.mock.calls[0]?.[0])).toContain("boom while saving");
  });

  test("only error: lines become a problem of the work log", () => {
    const undo = installProblemLog("host", { console: { error: () => undefined, warn: () => undefined } });
    try {
      hostLog("started pid 1");
      hostLog("error: unhandled rejection; the host keeps running: boom (at run (/a/b.ts:1:1))");
    } finally {
      undo();
    }
    expect(readWork()).toEqual([expect.objectContaining({ kind: "problem", where: "host", text: "unhandled rejection; the host keeps running: boom" })]);
  });

  test("rotation keeps the host's own O_APPEND stderr fd writing into host.log", () => {
    ensureHostDir();
    writeFileSync(hostLogPath(), "x".repeat(LOG_ROTATE_BYTES + 1));
    const fd = openSync(hostLogPath(), "a"); // what spawnHost hands the daemon as stdout/stderr
    try {
      hostLog("after rotation");
      writeSync(fd, "stderr line\n");
    } finally {
      closeSync(fd);
    }
    const now = readFileSync(hostLogPath(), "utf8");
    expect(now).toContain("after rotation");
    expect(now).toContain("stderr line");
    expect(now.length).toBeLessThan(1000);
    expect(readFileSync(`${hostLogPath()}.1`, "utf8")).toHaveLength(LOG_ROTATE_BYTES + 1);
  });
});

describe("state.json records", () => {
  const write = (managers: unknown[]) => {
    ensureHostDir();
    writeFileSync(hostStatePath(), JSON.stringify({ version: 1, managers, pins: {} }));
  };

  test("a null or partial record is a broken file, not a boot crash", () => {
    for (const bad of [null, 7, [], { id: "a" }, { cwd: "/x" }, { id: "", cwd: "/x" }, { id: "a", cwd: "/x", restarts: "no" }]) {
      write([bad]);
      expect(() => loadBootState()).toThrow("invalid host state");
    }
    write([{ id: "a", cwd: "/x" }]);
    // the boot read also backfills the chat title (the project alone, as a partial record has no creation date), the identity label and the call name
    expect(loadBootState().managers).toEqual([{ id: "a", cwd: "/x", restarts: [], title: "x", titleRank: 4, label: expect.stringMatching(/ · x$/), callName: expect.stringMatching(/^[a-z]/), animal: expect.any(String), callNameSource: "auto" } as unknown as ManagerRecord]);
    write([{ cwd: "/x" }]);
    expect(loadState().managers).toHaveLength(1); // readers of one field stay lenient
  });

  test("the boot read routes a bad record to the rebuild", () => {
    write([null]);
    const rebuilt = [{ id: "r1" }] as ManagerRecord[];
    const { state, corrupt } = loadStateOrRecover(() => rebuilt);
    expect(state.managers).toBe(rebuilt);
    expect(corrupt).toStartWith("state.json.corrupt-");
    expect(existsSync(hostStatePath())).toBe(false);
  });

  test("a missing state file is rebuilt too when chats are known, so their children are not left running unseen; a first start is empty", () => {
    const rebuilt = [{ id: "r1", cwd: "/x" }] as ManagerRecord[];
    expect(loadStateOrRecover(() => rebuilt)).toMatchObject({ state: { managers: [{ id: "r1" }] }, corrupt: null });
    expect(loadStateOrRecover(() => [])).toEqual({ state: emptyState(), corrupt: null });
  });
});

test("under test, a write outside the tmpdir throws and a tmp one passes", () => {
  expect(() => assertTestWriteSafe("/Users/someone/real-home/host/state.json")).toThrow("outside");
  expect(() => assertTestWriteSafe(hostStatePath())).not.toThrow();
  expect(() => saveState(emptyState(), "/nonexistent-home/host/state.json")).toThrow("refusing to write");
});

test("a debounced save keeps the path of scheduling time, whatever the env says when it fires", () => {
  ensureHostDir(); // the first app dir exists; the flush below only creates the other one
  const first = hostStatePath();
  const state = { ...emptyState(), pins: { k: "s2" } };
  saveStateDebounced(state, 10_000);
  const saved = process.env.CLAUDE_MANAGER_HOME;
  process.env.CLAUDE_MANAGER_HOME = join(process.env.HOME!, "other-app"); // another tmp app dir: the save must still land in the first
  try {
    flushState();
  } finally {
    process.env.CLAUDE_MANAGER_HOME = saved;
  }
  expect(loadState(first)).toEqual(state);
});

test("a failed flush keeps the change pending until a write succeeds", () => {
  ensureHostDir();
  mkdirSync(hostStatePath()); // rename onto a directory fails
  const state = { ...emptyState(), pins: { k: "s1" } };
  saveStateDebounced(state, 10_000);
  expect(() => flushState()).toThrow("write");
  rmSync(hostStatePath(), { recursive: true });
  flushState();
  expect(loadState()).toEqual(state);
});

test("a corrupt starts file reads as no starts (logged), so auto-start is not blocked", () => {
  ensureHostDir();
  writeFileSync(hostStartsPath(), "{broken");
  expect(readStarts()).toEqual([]);
  expect(readFileSync(hostLogPath(), "utf8")).toContain("starting the restart count over");
});

describe("host serve process guards", () => {
  test("installs both handlers and removes them", () => {
    const g = guardProcess(async () => undefined, () => undefined);
    expect(process.listeners("unhandledRejection")).toContain(g.onRejection);
    expect(process.listeners("uncaughtException")).toContain(g.onException);
    g.remove();
    expect(process.listeners("unhandledRejection")).not.toContain(g.onRejection);
    expect(process.listeners("uncaughtException")).not.toContain(g.onException);
  });

  test("errors are logged and the host keeps running; an exception storm shuts it down once", async () => {
    const logs: string[] = [];
    const stops: string[] = [];
    const clock = { t: 0 };
    const g = guardProcess(async (why) => void stops.push(why), (l) => logs.push(l), () => clock.t);
    g.remove(); // the handlers are called directly: a real uncaughtException would reach bun's own listener
    g.onRejection(new Error("side job"));
    expect(logs[0]).toContain("unhandled rejection; the host keeps running: side job");
    for (let i = 1; i < FATAL_EXCEPTIONS; i++) g.onException(new Error(`e${i}`));
    clock.t += FATAL_WINDOW_MS; // the earlier ones age out of the window
    g.onException(new Error("late"));
    expect(stops).toEqual([]);
    expect(g.state.fatal).toBe(false);
    for (let i = 1; i < FATAL_EXCEPTIONS; i++) g.onException(new Error(`burst${i}`));
    g.onException(new Error("one more"));
    expect(stops).toEqual(["repeated uncaught exceptions"]);
    expect(g.state.fatal).toBe(true);
    expect(logs.filter((l) => l.includes("stopping the host"))).toHaveLength(1);
    expect(logs.every((l) => l.startsWith("error:"))).toBe(true);
  });
});
