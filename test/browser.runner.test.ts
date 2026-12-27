import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { RUNNER_TIMEOUT_CODE, RUNNER_TIMEOUT_MS, realRunner } from "../src/browser/browser.runner.ts";
import { alive, slowBinary } from "./browser/slow.ab";
import { useTempHome } from "./test.home.ts";

useTempHome();

// test-only: the runner timeout. It starts at spawn, so it must outlast a loaded machine starting `sh` and writing the pid file.
const SHORT_MS = 1500;
const HANG_S = 30; // test-only: how long the fake binary would sleep

test("a call that outlives the timeout is killed and ends with code 124 and a timed-out line", async () => {
  const { bin, pidFile } = slowBinary(HANG_S);
  const run = realRunner(async () => bin, SHORT_MS);
  const t0 = Date.now();
  const r = await run(["--session", "b-1", "wait"]);
  expect(Date.now() - t0).toBeLessThan(HANG_S * 1000 / 2);
  expect(r.code).toBe(RUNNER_TIMEOUT_CODE);
  expect(r.err).toContain(`timed out after ${SHORT_MS} ms`);
  const pid = Number(readFileSync(pidFile, "utf8"));
  expect(pid).toBeGreaterThan(0);
  for (let i = 0; i < 40 && alive(pid); i++) await Bun.sleep(25);
  expect(alive(pid)).toBe(false); // its own child is gone, not just forgotten
});

test("each call sends its page timeout, and agent-browser's notice about the change is not passed on", async () => {
  const bin = join(mkdtempSync(join(tmpdir(), "rnote-")), "ab");
  writeFileSync(bin, '#!/bin/sh\necho "$AGENT_BROWSER_DEFAULT_TIMEOUT"\necho "⚠ default-timeout: 25000 → 5000 (--default-timeout), applied" >&2\necho "kept" >&2\n');
  chmodSync(bin, 0o755);
  const run = realRunner(async () => bin);
  expect(await run(["--version"], undefined, { pageTimeoutMs: 5000 })).toEqual({ code: 0, out: "5000\n", err: "kept\n" });
  expect((await run(["--version"])).out).toBe("25000\n");
  rmSync(dirname(bin), { recursive: true });
});

test("a call that ends in time is untouched by the timeout", async () => {
  const { bin } = slowBinary(0);
  const r = await realRunner(async () => bin, RUNNER_TIMEOUT_MS)(["--version"]);
  expect(r.code).toBe(0);
});
