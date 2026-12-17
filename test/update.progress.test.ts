import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createProgress, fileProgress, formatBar, type UpdateRunState, writeStateFile } from "../src/update/update.progress.ts";
import { expectMode } from "./test.platform.ts";

const MB = 1_048_576;

describe("formatBar", () => {
  test("percent, MB and speed", () => {
    expect(formatBar(30 * MB, 62.5 * MB, 4.1 * MB)).toBe("[####------] 48%  30.0/62.5 MB  4.1 MB/s");
    expect(formatBar(0, 10 * MB, 0)).toBe("[----------] 0%  0.0/10.0 MB  0.0 MB/s");
    expect(formatBar(10 * MB, 10 * MB, MB)).toBe("[##########] 100%  10.0/10.0 MB  1.0 MB/s");
  });
  test("unknown length shows bytes and speed only", () => {
    expect(formatBar(5 * MB, null, 2 * MB)).toBe("5.0 MB  2.0 MB/s");
  });
});

function capture(tty: boolean, quiet = false) {
  const log = { out: "" };
  let t = 1;
  const ui = createProgress({ write: (s) => (log.out += s) }, tty, quiet, () => (t += 500));
  return { log, ui };
}

describe("createProgress", () => {
  test("non-TTY prints step lines and never a carriage return", () => {
    const { log, ui } = capture(false);
    ui.step("Downloading x");
    ui.download(MB, 2 * MB);
    ui.download(2 * MB, 2 * MB);
    ui.endDownload();
    expect(log.out).toBe("Downloading x\n");
    expect(log.out).not.toContain("\r");
  });
  test("TTY redraws with \\r and ends the line", () => {
    const { log, ui } = capture(true);
    ui.download(MB, 2 * MB);
    ui.download(2 * MB, 2 * MB);
    ui.endDownload();
    expect(log.out.split("\r").length).toBe(3);
    expect(log.out.endsWith("\n")).toBe(true);
  });
  test("redraws are throttled", () => {
    const log = { out: "" };
    const ui = createProgress({ write: (s) => (log.out += s) }, true, false, () => 1000);
    for (let i = 1; i < 50; i++) ui.download(i, 100);
    expect(log.out.split("\r").length).toBe(2);
  });
  test("quiet prints nothing", () => {
    const { log, ui } = capture(true, true);
    ui.step("x");
    ui.download(1, 2);
    ui.endDownload();
    expect(log.out).toBe("");
  });
});

describe("fileProgress", () => {
  const init: UpdateRunState = { phase: "starting", step: "Starting…", done: 0, total: null, from: "1.0.0", to: null, pid: 7, supervised: true };
  function make(clock: { t: number }) {
    const writes: UpdateRunState[] = [];
    const p = fileProgress("/unused", init, (_path, text) => void writes.push(JSON.parse(text)), () => clock.t);
    return { p, writes };
  }

  test("writes the first state at once, then every phase change and step", () => {
    const { p, writes } = make({ t: 0 });
    p.set({ phase: "downloading", to: "2.0.0" });
    p.step("Verifying checksum…");
    expect(writes.map((w) => [w.phase, w.step, w.to])).toEqual([["starting", "Starting…", null], ["downloading", "Starting…", "2.0.0"], ["downloading", "Verifying checksum…", "2.0.0"]]);
  });

  test("download progress is written at most about 4 times a second, and the final byte always", () => {
    const clock = { t: 1000 };
    const { p, writes } = make(clock);
    for (let i = 1; i <= 99; i++) { clock.t += 10; p.download(i, 100); } // 990 ms of chunks
    p.download(100, 100);
    expect(writes.length).toBeLessThanOrEqual(6); // initial + 3-4 throttled + the last
    expect(writes.at(-1)).toMatchObject({ done: 100, total: 100 });
  });

  test("a failing write is logged, not thrown", () => {
    const errors: string[] = [];
    const real = console.error;
    console.error = (m: string) => void errors.push(m);
    try {
      const p = fileProgress("/p", init, () => { throw new Error("disk full"); });
      p.set({ phase: "checking" });
    } finally {
      console.error = real;
    }
    expect(errors.length).toBe(2);
    expect(errors[0]).toContain("disk full");
  });

  test("writeStateFile writes atomically with mode 0600", () => {
    const dir = mkdtempSync(join(tmpdir(), "cm-prog-"));
    try {
      const path = join(dir, "run", "state.json");
      writeStateFile(path, '{"a":1}');
      expect(readFileSync(path, "utf8")).toBe('{"a":1}');
      expectMode(path, 0o600);
      expect(existsSync(`${path}.tmp`)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
