import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// native/macos/app.swap.sh against small signed (ad hoc) apps in a folder whose name has spaces and quotes. CM_SWAP_OPEN
// is a stub that records what would be opened and, like `open`, starts the app's program (a short sleep) unless told not to.
const SCRIPT = join(import.meta.dir, "..", "native", "macos", "app.swap.sh");
const ODD = `it's a "dir" (x)`; // test-only

let dir: string, apps: string, unzipped: string;
let target: string, staged: string, backup: string, opened: string, opener: string;

function app(path: string, marker: string) {
  const contents = join(path, "Contents");
  mkdirSync(join(contents, "MacOS"), { recursive: true });
  mkdirSync(join(contents, "Resources"), { recursive: true });
  writeFileSync(join(contents, "Resources", "marker"), marker);
  writeFileSync(join(contents, "MacOS", "Main"), "#!/bin/sh\nsleep 2\n");
  chmodSync(join(contents, "MacOS", "Main"), 0o755);
  const plist = join(contents, "Info.plist");
  for (const argv of [["plutil", "-create", "xml1", plist], ["plutil", "-insert", "CFBundleIdentifier", "-string", "dev.example.swap", plist], ["plutil", "-insert", "CFBundleExecutable", "-string", "Main", plist], ["codesign", "-s", "-", "--force", path]]) {
    expect(Bun.spawnSync(argv, { stderr: "pipe" }).exitCode).toBe(0);
  }
}
const marker = (path: string) => readFileSync(join(path, "Contents", "Resources", "marker"), "utf8");

beforeEach(() => {
  dir = join(mkdtempSync(join(tmpdir(), "cm-swap-")), ODD);
  apps = join(dir, "Apps");
  unzipped = join(dir, "staging", "unzipped");
  target = join(apps, "claude-manager.app");
  staged = join(unzipped, "claude-manager.app");
  backup = join(dir, "staging", "previous.app");
  opened = join(dir, "opened.txt");
  opener = join(dir, "open.sh");
  mkdirSync(dir, { recursive: true });
  writeFileSync(opener, `#!/bin/sh\necho "$1" >> '${opened.replace(/'/g, `'\\''`)}'\n[ -n "\${STUB_FAIL:-}" ] && exit 1\n[ -n "\${STUB_NO_LAUNCH:-}" ] || "$1/Contents/MacOS/Main" &\nexit 0\n`);
  chmodSync(opener, 0o755);
  app(target, "old");
  app(staged, "new");
});
afterEach(() => {
  for (const d of [apps, unzipped]) if (existsSync(d)) chmodSync(d, 0o755);
  rmSync(join(dir, ".."), { recursive: true, force: true });
});

async function swap(pid: number, env: Record<string, string> = {}) {
  const proc = Bun.spawn(["/bin/sh", SCRIPT, String(pid), target, staged, backup], { env: { ...process.env, CM_SWAP_OPEN: opener, CM_SWAP_WAIT: "5", CM_SWAP_LAUNCH_WAIT: "1", ...env }, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { out: out + err, code, opened: existsSync(opened) ? readFileSync(opened, "utf8").trim().split("\n") : [] };
}

/** A pid that has already exited. */
const deadPid = () => Number(Bun.spawnSync(["/bin/sh", "-c", "echo $$"]).stdout.toString().trim());

describe.skipIf(process.platform !== "darwin")("app.swap.sh", () => {
  test("waits for the app to quit, swaps, keeps the old app as the backup and sees the new one running", async () => {
    const running = Bun.spawn(["sleep", "0.5"]);
    const started = Date.now();
    const r = await swap(running.pid);
    expect(Date.now() - started).toBeGreaterThanOrEqual(400);
    expect(r.out).toContain("installed");
    expect(r.code).toBe(0);
    expect(marker(target)).toBe("new");
    expect(marker(backup)).toBe("old");
    expect(existsSync(staged)).toBe(false);
    expect(r.opened).toEqual([target]);
  });

  test("a new app that never starts is moved back out and the old app opens", async () => {
    const r = await swap(deadPid(), { STUB_NO_LAUNCH: "1" });
    expect(r.code).toBe(1);
    expect(r.out).toContain("did not start within 1s");
    expect(marker(target)).toBe("old");
    expect(marker(staged)).toBe("new");
    expect(r.opened).toEqual([target, target]);
  });

  test("an open that fails puts the old app back", async () => {
    const r = await swap(deadPid(), { STUB_FAIL: "1" });
    expect(r.code).toBe(1);
    expect(r.out).toContain("could not open the new app");
    expect(marker(target)).toBe("old");
  });

  test("a failed move puts the old app back and opens it", async () => {
    chmodSync(unzipped, 0o555); // the staged app can't be moved out of a read-only folder
    const r = await swap(deadPid());
    expect(r.code).toBe(1);
    expect(r.out).toContain("putting the old app back");
    expect(marker(target)).toBe("old");
    expect(r.opened).toEqual([target]);
  });

  test("a staged app whose signature broke after staging: nothing changes", async () => {
    writeFileSync(join(staged, "Contents", "Resources", "marker"), "tampered");
    const r = await swap(deadPid());
    expect(r.code).toBe(1);
    expect(r.out).toContain("signature is not valid");
    expect(marker(target)).toBe("old");
    expect(r.opened).toEqual([target]);
  });

  test("a folder it can't write to: nothing changes, the old app opens again", async () => {
    chmodSync(apps, 0o555);
    const r = await swap(deadPid());
    expect(r.code).toBe(1);
    expect(r.out).toContain("drag the new claude-manager.app there by hand");
    expect(marker(target)).toBe("old");
    expect(marker(staged)).toBe("new");
  });

  test("an app that never quits: nothing changes and nothing opens", async () => {
    const r = await swap(process.pid, { CM_SWAP_WAIT: "1" });
    expect(r.code).toBe(1);
    expect(r.out).toContain("did not quit within 1s");
    expect(marker(target)).toBe("old");
    expect(r.opened).toEqual([]);
  });

  test("clears the download mark on the new app", async () => {
    expect(Bun.spawnSync(["xattr", "-w", "com.apple.quarantine", "0081;0;test;", staged]).exitCode).toBe(0);
    const r = await swap(deadPid());
    expect(r.code).toBe(0);
    expect(Bun.spawnSync(["xattr", "-p", "com.apple.quarantine", target]).exitCode).not.toBe(0);
  });
});
