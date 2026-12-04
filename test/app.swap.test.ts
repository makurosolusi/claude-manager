import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// native/macos/app.swap.sh against dummy .app folders; CM_SWAP_OPEN records what would be opened instead of opening it.
const SCRIPT = join(import.meta.dir, "..", "native", "macos", "app.swap.sh");

let dir: string;
let target: string, staged: string, backup: string, opened: string, opener: string;

function app(path: string, marker: string) {
  mkdirSync(join(path, "Contents"), { recursive: true });
  writeFileSync(join(path, "Contents", "marker"), marker);
}
const marker = (path: string) => readFileSync(join(path, "Contents", "marker"), "utf8");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cm-swap-"));
  target = join(dir, "Applications", "claude-manager.app");
  staged = join(dir, "staging", "unzipped", "claude-manager.app");
  backup = join(dir, "staging", "previous.app");
  opened = join(dir, "opened.txt");
  opener = join(dir, "open.sh");
  writeFileSync(opener, `#!/bin/sh\necho "$@" >> "${opened}"\n`);
  chmodSync(opener, 0o755);
  app(target, "old");
  app(staged, "new");
});
afterEach(() => {
  chmodSync(join(dir, "Applications"), 0o755);
  rmSync(dir, { recursive: true, force: true });
});

async function swap(pid: number, wait = "5") {
  const proc = Bun.spawn(["/bin/sh", SCRIPT, String(pid), target, staged, backup], { env: { ...process.env, CM_SWAP_OPEN: opener, CM_SWAP_WAIT: wait }, stdout: "pipe", stderr: "pipe" });
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return { out, code, opened: existsSync(opened) ? readFileSync(opened, "utf8").trim() : "" };
}

/** A pid that has already exited. */
function deadPid(): number {
  const p = Bun.spawnSync(["/bin/sh", "-c", "echo $$"]);
  return Number(p.stdout.toString().trim());
}

describe("app.swap.sh", () => {
  test("waits for the app to quit, swaps, keeps the old app as the backup and opens the new one", async () => {
    const app = Bun.spawn(["sleep", "0.5"]);
    const started = Date.now();
    const r = await swap(app.pid);
    expect(Date.now() - started).toBeGreaterThanOrEqual(400);
    expect(r.code).toBe(0);
    expect(marker(target)).toBe("new");
    expect(marker(backup)).toBe("old");
    expect(existsSync(staged)).toBe(false);
    expect(r.opened).toBe(target);
  });

  test("a failed move puts the old app back and opens it", async () => {
    rmSync(staged, { recursive: true });
    const r = await swap(deadPid());
    expect(r.code).toBe(1);
    expect(r.out).toContain("putting the old app back");
    expect(marker(target)).toBe("old");
    expect(existsSync(backup)).toBe(false);
    expect(r.opened).toBe(target);
  });

  test("a folder it can't write to: nothing changes, the old app opens again", async () => {
    chmodSync(join(dir, "Applications"), 0o555);
    const r = await swap(deadPid());
    expect(r.code).toBe(1);
    expect(r.out).toContain("drag the new claude-manager.app there by hand");
    expect(marker(target)).toBe("old");
    expect(marker(staged)).toBe("new");
    expect(r.opened).toBe(target);
  });

  test("an app that never quits: nothing changes and nothing opens", async () => {
    const r = await swap(process.pid, "1");
    expect(r.code).toBe(1);
    expect(r.out).toContain("did not quit within 1s");
    expect(marker(target)).toBe("old");
    expect(r.opened).toBe("");
  });

  test.skipIf(process.platform !== "darwin")("clears the download mark on the new app", async () => {
    expect(Bun.spawnSync(["xattr", "-w", "com.apple.quarantine", "0081;0;test;", staged]).exitCode).toBe(0);
    const r = await swap(deadPid());
    expect(r.code).toBe(0);
    expect(Bun.spawnSync(["xattr", "-p", "com.apple.quarantine", target]).exitCode).not.toBe(0);
  });
});
