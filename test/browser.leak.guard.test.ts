import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { failOnLeak, leakedUnder, recordedPids } from "./browser/leak.guard";

let home = "";
const started: ReturnType<typeof Bun.spawn>[] = [];
afterEach(() => {
  for (const p of started.splice(0)) p.kill("SIGKILL"); // the exact children this test started
  if (home) rmSync(home, { recursive: true, force: true });
});

/** A stand-in daemon: its command line names agent-browser and the temp home, as a real one's does. */
function daemonUnder(dir: string, name = "agent-browser"): number {
  // Two commands, so sh stays the process (a lone one is exec'd and the command line loses the names).
  const p = Bun.spawn(["sh", "-c", "sleep 30; true", name, "--daemon", dir], { stdout: "ignore", stderr: "ignore", stdin: "ignore" });
  started.push(p);
  return p.pid;
}

describe("the browser test leak guard", () => {
  test("fails a test that leaves a daemon under its home, and stops that exact pid", () => {
    home = mkdtempSync(join(tmpdir(), "bleak-"));
    const pid = daemonUnder(home);
    expect(leakedUnder(home, [pid])).toEqual([pid]);
    expect(() => failOnLeak(home, [pid])).toThrow(/left agent-browser running.*close the session by its id/);
    expect(leakedUnder(home, [pid])).toEqual([]);
  });

  test("ignores a recorded pid whose command line is not agent-browser under this home", () => {
    home = mkdtempSync(join(tmpdir(), "bleak-"));
    const elsewhere = daemonUnder(join(tmpdir(), "somewhere-else"));
    const renamed = daemonUnder(home, "something-else");
    expect(leakedUnder(home, [elsewhere, renamed])).toEqual([]);
    expect(() => failOnLeak(home, [elsewhere, renamed])).not.toThrow();
  });

  test("reads the pids of the runtime dir's .pid files only", () => {
    home = mkdtempSync(join(tmpdir(), "bleak-"));
    mkdirSync(join(home, "run"));
    writeFileSync(join(home, "run", "b-x-1.pid"), "4242\n");
    writeFileSync(join(home, "run", "b-x-1.sock"), "9999");
    expect(recordedPids(join(home, "run"))).toEqual([4242]);
    expect(recordedPids(join(home, "none"))).toEqual([]);
  });
});
