import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { obtainRelease, preparedDir, preparedPath, preparedView, prepareLockPath, prepareRelease, SILENT_MS } from "../src/update/update.prepared.ts";
import { installRelease, type ReleaseSource } from "../src/update/update.service.ts";
import { posixOnly } from "./test.platform.ts";

process.env.CLAUDE_MANAGER_UPDATE_TEST = "1"; // test-only: lets the fake release server on loopback http be used
const TAG = "v99.0.0"; // test-only
const ASSET = "claude-manager-linux-x64";
const HOUR = 60 * 60_000;
const FULL = Buffer.from("#!/bin/sh\necho 99.0.0\nexit 0\n");
const sha = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex");

let downloads = 0;
let broken = false;
let gate: Promise<void> = Promise.resolve();
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(req) {
    const name = new URL(req.url).pathname.split("/").pop();
    if (name === "SHA256SUMS") return new Response(`${sha(FULL)}  ${ASSET}\n`);
    if (name !== ASSET) return new Response("not found", { status: 404 });
    downloads++;
    await gate;
    return broken ? new Response("no", { status: 500 }) : new Response(FULL);
  },
});
afterAll(() => server.stop(true));
const base = `http://127.0.0.1:${server.port}`;
const src: ReleaseSource = { repo: "test-owner/claude-manager", api: base, download: base };

let dir: string;
let target: string;
let out: string;
let log: ReturnType<typeof spyOn>;
const quiet = () => {};
const prepare = () => prepareRelease(TAG, ASSET, target, src, quiet);
const obtain = () => obtainRelease(TAG, ASSET, out, src, undefined, target);
const file = () => preparedPath(TAG, ASSET);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cm-prepared-test-"));
  target = join(dir, "claude-manager");
  out = join(dir, "new");
  writeFileSync(target, "#!/bin/sh\necho 1.0.0\n", { mode: 0o755 });
  downloads = 0;
  broken = false;
  gate = Promise.resolve();
  log = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  log.mockRestore();
  rmSync(preparedDir(), { recursive: true, force: true });
  rmSync(dir, { recursive: true, force: true });
});

describe("a release downloaded ahead", () => {
  posixOnly("#!/bin/sh stand-in releases").test("is installed without a second download and removed afterwards", async () => {
    await prepare();
    await prepare(); // the next tick
    expect(downloads).toBe(1);
    expect(preparedView()).toEqual({ version: "99.0.0", state: "ready", total: FULL.length });
    expect(statSync(preparedDir()).mode & 0o777).toBe(0o700);
    expect(readFileSync(target, "utf8")).toContain("1.0.0"); // preparing installed nothing
    await installRelease(TAG, target, ASSET, src);
    expect(downloads).toBe(1);
    expect(readFileSync(target)).toEqual(FULL);
    expect(existsSync(file())).toBe(false);
    expect(preparedView()).toBeNull();
  });

  test("tampered with, it is rejected, deleted and downloaded again", async () => {
    await prepare();
    writeFileSync(file(), "tampered");
    await obtain();
    expect(readFileSync(out)).toEqual(FULL);
    expect(downloads).toBe(2);
    expect(existsSync(file())).toBe(false);
    expect(String(log.mock.calls[0]![0])).toContain("does not match SHA256SUMS");
  });

  posixOnly("symlinks").test("is never used through a symlink, even one to the right bytes", async () => {
    mkdirSync(preparedDir(), { recursive: true });
    const real = join(dir, "elsewhere");
    writeFileSync(real, FULL);
    symlinkSync(real, file());
    await obtain();
    expect(downloads).toBe(1);
    expect(existsSync(file())).toBe(false);
    expect(readFileSync(real)).toEqual(FULL);
  });

  test("older downloads are removed", async () => {
    mkdirSync(preparedDir(), { recursive: true });
    writeFileSync(join(preparedDir(), `${ASSET}-v98.0.0`), "old");
    await prepare();
    expect(readdirSync(preparedDir()).filter((n) => !n.startsWith("prepare."))).toEqual([`${ASSET}-${TAG}`]);
  });

  test("a failure is told and tried again after 1 h, 6 h, then every 24 h; Update never waits", async () => {
    broken = true;
    let clock = Date.now();
    const tick = (tag = TAG) => prepareRelease(tag, ASSET, target, src, quiet, { now: () => clock });
    await tick();
    expect(preparedView()).toMatchObject({ version: "99.0.0", state: "failed", error: expect.stringContaining("HTTP 500") });
    expect(existsSync(file())).toBe(false);
    let tries = 1;
    for (const hours of [1, 6, 24, 24]) {
      clock += hours * HOUR - 1;
      await tick();
      expect(downloads).toBe(tries);
      clock += 1;
      await tick();
      expect(downloads).toBe(++tries);
    }
    await expect(obtain()).rejects.toThrow("HTTP 500");
    expect(downloads).toBe(++tries);
    await tick("v99.0.1"); // a new tag starts afresh
    expect(downloads).toBe(++tries);
    expect(preparedView()).toMatchObject({ version: "99.0.1", state: "failed" });
    broken = false;
    clock += 24 * HOUR;
    await tick();
    expect(preparedView()?.state).toBe("ready");
  });

  test("a holder whose pid looks alive but gives no sign of life is taken over", async () => {
    const old = Date.now() - SILENT_MS - 1_000;
    mkdirSync(preparedDir(), { recursive: true });
    const stuck = () => {
      writeFileSync(prepareLockPath(), JSON.stringify({ pid: process.pid, hostname: hostname(), startedAt: new Date(old).toISOString() }));
      utimesSync(prepareLockPath(), new Date(old), new Date(old));
      writeFileSync(join(preparedDir(), "prepare.json"), JSON.stringify({ version: "99.0.0", file: `${ASSET}-${TAG}`, state: "downloading", done: 1, total: 9, pid: process.pid, at: old, moved: old }));
    };
    stuck();
    expect(preparedView()).toBeNull();
    await prepare();
    expect(preparedView()?.state).toBe("ready");
    rmSync(file());
    stuck();
    await obtain();
    expect(readFileSync(out)).toEqual(FULL);
  });

  test("a running download keeps its heartbeat, and Update takes over when no byte arrives", async () => {
    let open!: () => void;
    gate = new Promise((r) => (open = r));
    let clock = Date.now();
    const now = () => clock;
    const running = prepareRelease(TAG, ASSET, target, src, quiet, { now, beatMs: 5 });
    while (downloads === 0) await Bun.sleep(5);
    clock += 20 * 60_000;
    const status = () => JSON.parse(readFileSync(join(preparedDir(), "prepare.json"), "utf8"));
    while (status().at !== clock) await Bun.sleep(5); // the heartbeat, with no byte arriving
    expect(preparedView(clock)?.state).toBe("downloading");
    gate = Promise.resolve(); // only the first request hangs
    await obtainRelease(TAG, ASSET, out, src, undefined, target, { now });
    expect(readFileSync(out)).toEqual(FULL);
    expect(downloads).toBe(2);
    open();
    await running;
  });

  test("a status that cannot be written neither fails the download nor leaves the card downloading", async () => {
    let writes = 0;
    const write = (path: string, text: string) => {
      if (writes++ > 0) throw new Error("ENOSPC");
      writeFileSync(path, text);
    };
    await prepareRelease(TAG, ASSET, target, src, quiet, { write });
    expect(existsSync(file())).toBe(true);
    expect(preparedView(Date.now() + SILENT_MS + 1)).toBeNull();
    await prepare(); // the file is there: recorded, not downloaded again
    expect(preparedView()?.state).toBe("ready");
    expect(downloads).toBe(1);
  });

  test("an updates folder that cannot be used never fails the update", async () => {
    writeFileSync(preparedDir(), "a file of that name");
    await obtain();
    expect(readFileSync(out)).toEqual(FULL);
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]![0])).toContain("downloading it now");
  });

  test("a prepared file that cannot be copied is kept", async () => {
    await prepare();
    await obtainRelease(TAG, ASSET, out, src, undefined, target, { copy: () => { throw new Error("ENOSPC"); } });
    expect(readFileSync(out)).toEqual(FULL);
    expect(downloads).toBe(2);
    expect(readFileSync(file())).toEqual(FULL);
  });

  test("Update pressed while it is being prepared waits for it: one download", async () => {
    let open!: () => void;
    gate = new Promise((r) => (open = r));
    const running = prepare();
    while (downloads === 0) await Bun.sleep(5);
    expect(preparedView()?.state).toBe("downloading");
    await prepare(); // a second preparation does nothing
    const steps: string[] = [];
    const waiting = obtainRelease(TAG, ASSET, out, src, { step: (s) => steps.push(s), download: quiet, endDownload: quiet }, target);
    await Bun.sleep(50);
    expect(existsSync(out)).toBe(false);
    open();
    await Promise.all([running, waiting]);
    expect(readFileSync(out)).toEqual(FULL);
    expect(downloads).toBe(1);
    expect(steps).toContain("Waiting for the download that is already running…");
  });

  test("only a plain version tag becomes a file name", () => {
    expect(() => preparedPath("v1.0.0/../../x", ASSET)).toThrow("not a release tag");
  });
});
