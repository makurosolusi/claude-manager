import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { appAssetName, assertSelfContained, checkAppUpdate, stageAppUpdate, stagingDir, teamId, verifyArgs } from "../src/update/update.app.ts";
import type { ReleaseSource } from "../src/update/update.service.ts";
import { useTempHome } from "./test.home.ts";

process.env.CLAUDE_MANAGER_UPDATE_TEST = "1"; // test-only: lets the fake release server on loopback http be used
const ctx = useTempHome();
const REPO = "test-owner/claude-manager"; // test-only
const BUNDLE_ID = "dev.example.claude-manager"; // test-only
const CURRENT = "1.0.0"; // test-only
const NEW = "1.1.0"; // test-only
const ASSET = appAssetName("arm64");
const sha = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest("hex");
const fixtures = mkdtempSync(join(tmpdir(), "cm-appupd-fx-"));

// Fake GitHub: the latest release and its downloads, swapped per test.
let files: Record<string, string | Blob> = {};
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const body = files[new URL(req.url).pathname];
    return body === undefined ? new Response("not found", { status: 404 }) : new Response(body);
  },
});
afterAll(() => {
  server.stop(true);
  rmSync(fixtures, { recursive: true, force: true });
});
const base = `http://127.0.0.1:${server.port}`;
const src: ReleaseSource = { repo: REPO, api: base, download: base };

/** A minimal signed (ad hoc) app: Info.plist, a main program and a claude-manager that prints `cliVersion`. */
function makeApp(dir: string, version: string, opts: { id?: string; cliVersion?: string; sign?: boolean } = {}): string {
  const app = join(dir, "claude-manager.app");
  const macos = join(app, "Contents", "MacOS");
  mkdirSync(macos, { recursive: true });
  for (const [name, out] of [["Main", "main"], ["claude-manager", opts.cliVersion ?? version]] as const) {
    writeFileSync(join(macos, name), `#!/bin/sh\necho ${out}\n`);
    chmodSync(join(macos, name), 0o755);
  }
  const plist = join(app, "Contents", "Info.plist");
  const run = (argv: string[]) => expect(Bun.spawnSync(argv, { stderr: "pipe" }).exitCode).toBe(0);
  run(["plutil", "-create", "xml1", plist]);
  for (const [k, v] of [["CFBundleIdentifier", opts.id ?? BUNDLE_ID], ["CFBundleExecutable", "Main"], ["CFBundleShortVersionString", version]] as [string, string][]) run(["plutil", "-insert", k, "-string", v, plist]);
  if (opts.sign !== false) run(["codesign", "-s", "-", "--force", "--deep", app]);
  return app;
}

/** Zips an app as the release workflow does and publishes it as `tag` (with its sha256 unless `sums` is given); `zipDir` zips a folder's contents instead. */
function publish(tag: string, app?: string, sums?: string, zipDir?: string) {
  const dl = (name: string) => `/${REPO}/releases/download/${tag}/${name}`;
  files = { [`/repos/${REPO}/releases/latest`]: JSON.stringify({ tag_name: tag, body: "## Added\n- a thing", assets: app || zipDir ? [{ name: ASSET, size: 1234 }] : [] }) };
  if (!app && !zipDir) return;
  const zip = join(fixtures, `${tag}-${Math.random()}.zip`);
  expect(Bun.spawnSync(zipDir ? ["ditto", "-c", "-k", zipDir, zip] : ["ditto", "-c", "-k", "--keepParent", app!, zip]).exitCode).toBe(0);
  const bytes = readFileSync(zip);
  files[dl(ASSET)] = Bun.file(zip);
  files[dl("SHA256SUMS")] = sums ?? `${sha(bytes)}  ${ASSET}\n`;
}

const appIn = (name: string, version: string, opts?: Parameters<typeof makeApp>[2]) => makeApp(mkdtempSync(join(fixtures, `${name}-`)), version, opts);
const stage = (current: string) => stageAppUpdate(current, src, CURRENT, "arm64");

describe("checkAppUpdate", () => {
  test("a newer release: versions, notes, asset URL and size", async () => {
    publish(`v${NEW}`);
    files[`/repos/${REPO}/releases/latest`] = JSON.stringify({ tag_name: `v${NEW}`, body: "notes", assets: [{ name: ASSET, size: 99 }] });
    expect(await checkAppUpdate(src, CURRENT, "arm64")).toEqual({
      current: CURRENT, tag: `v${NEW}`, latest: NEW, newer: true, notes: "notes",
      asset: { name: ASSET, url: `${base}/${REPO}/releases/download/v${NEW}/${ASSET}`, size: 99 },
    });
  });

  test("same, older, prerelease or odd tags are not newer; a missing asset has no size", async () => {
    for (const tag of [`v${CURRENT}`, "v0.9.0", "v9.0.0-beta.1", "nightly"]) {
      publish(tag);
      const c = await checkAppUpdate(src, CURRENT, "arm64");
      expect(c.newer).toBe(false);
      expect(c.asset.size).toBeNull();
    }
  });

  test("asset name follows the Mac's architecture", () => {
    expect(appAssetName("arm64")).toBe("claude-manager-macos-arm64.app.zip");
    expect(appAssetName("x64")).toBe("claude-manager-macos-x86_64.app.zip");
  });

  test("a minor above 9 is newer: 3.10.0 over 3.9.0", async () => {
    publish("v3.10.0");
    expect((await checkAppUpdate(src, "3.9.0", "arm64")).newer).toBe(true);
  });

  test("signature check: a Team-signed app requires that team's Developer ID; an ad hoc one a valid signature", () => {
    expect(verifyArgs("/a.app", "ABCDE12345")).toEqual(["codesign", "--verify", "--deep", "--strict", '-R=anchor apple generic and certificate leaf[subject.OU] = "ABCDE12345"', "/a.app"]);
    expect(verifyArgs("/a.app", null)).toEqual(["codesign", "--verify", "--deep", "--strict", "/a.app"]);
    expect(() => verifyArgs("/a.app", 'X" or anchor apple')).toThrow("unexpected Team ID");
  });

  test("a loopback http source is refused without the test flag", async () => {
    delete process.env.CLAUDE_MANAGER_UPDATE_TEST;
    try {
      await expect(checkAppUpdate(src, CURRENT, "arm64")).rejects.toThrow("http://127.0.0.1");
    } finally {
      process.env.CLAUDE_MANAGER_UPDATE_TEST = "1";
    }
  });
});

describe.skipIf(process.platform !== "darwin")("stageAppUpdate (macOS: ditto, plutil, codesign)", () => {
  test("stages a verified newer app under the data folder", async () => {
    const current = appIn("cur", CURRENT);
    expect(teamId(current)).toBeNull(); // ad hoc
    publish(`v${NEW}`, appIn("new", NEW));
    const r = await stage(current);
    expect(r.version).toBe(NEW);
    expect(r.staged).toBe(join(appDir(), "app-update", NEW, "unzipped", "claude-manager.app"));
    expect(existsSync(join(r.staged, "Contents", "MacOS", "claude-manager"))).toBe(true);
    expect(readdirSync(join(stagingDir(), NEW))).toEqual(["unzipped"]); // the zip is gone
  });

  test("refuses, and leaves nothing staged, for a bad checksum, another bundle id, a wrong version or a bad signature", async () => {
    const current = appIn("cur", CURRENT);
    const cases: [() => void, string][] = [
      [() => publish(`v${NEW}`, appIn("new", NEW), `${"0".repeat(64)}  ${ASSET}\n`), "checksum mismatch"],
      [() => publish(`v${NEW}`, appIn("other", NEW, { id: "com.example.other" })), "is com.example.other, not"],
      [() => publish(`v${NEW}`, appIn("plist", "1.0.5")), "reports version 1.0.5, not 1.1.0"],
      [() => publish(`v${NEW}`, appIn("cli", NEW, { cliVersion: "1.0.5" })), "claude-manager reports 1.0.5, not 1.1.0"],
      [() => publish(`v${NEW}`, appIn("unsigned", NEW, { sign: false })), "signature is not valid"],
    ];
    for (const [setUp, message] of cases) {
      setUp();
      await expect(stage(current)).rejects.toThrow(message);
      expect(existsSync(join(stagingDir(), NEW))).toBe(false);
    }
  });

  test("refuses a staged app that is a symlink, or holds a link to outside itself", async () => {
    const current = appIn("cur", CURRENT);
    const real = appIn("real", NEW);
    const linkDir = mkdtempSync(join(fixtures, "link-"));
    symlinkSync(real, join(linkDir, "claude-manager.app"));
    publish(`v${NEW}`, undefined, undefined, linkDir);
    await expect(stage(current)).rejects.toThrow("is not a folder");
    const escaping = appIn("escape", NEW, { sign: false });
    symlinkSync("/etc", join(escaping, "Contents", "etc"));
    publish(`v${NEW}`, escaping);
    await expect(stage(current)).rejects.toThrow("outside the app");
    expect(existsSync(join(stagingDir(), NEW))).toBe(false);
  });

  test("a link that stays inside the app is fine", () => {
    const app = appIn("inside", NEW, { sign: false });
    symlinkSync("../MacOS/Main", join(app, "Contents", "Main-link"));
    expect(() => assertSelfContained(app)).not.toThrow();
  });

  test("refuses an older or equal release and a release without the app", async () => {
    const current = appIn("cur", CURRENT);
    publish("v0.9.0", appIn("old", "0.9.0"));
    await expect(stage(current)).rejects.toThrow("0.9.0 is not newer than 1.0.0");
    publish(`v${NEW}`);
    await expect(stage(current)).rejects.toThrow("no build for this Mac yet");
  });

  test("refuses while sleep mode is on, before downloading", async () => {
    const now = Date.now();
    mkdirSync(appDir(), { recursive: true });
    writeFileSync(join(appDir(), "config.json"), JSON.stringify({
      policy: { enabled: true, protect: "ask", scope: "user", overrides: {}, sleep: { since: new Date(now - 60_000).toISOString(), until: new Date(now + 3_600_000).toISOString(), projectDir: ctx.home, maxContinues: 3 } },
    }));
    publish(`v${NEW}`, appIn("new", NEW));
    await expect(stage(appIn("cur", CURRENT))).rejects.toThrow("sleep mode is on");
    expect(existsSync(stagingDir())).toBe(false);
  });
});

describe("setup update-check / update-stage (CLI, fake release)", () => {
  async function cli(args: string[]) {
    const env = { ...process.env, CLAUDE_MANAGER_REPO: REPO, CLAUDE_MANAGER_RELEASE_API: base, CLAUDE_MANAGER_RELEASE_DOWNLOAD: base };
    const proc = Bun.spawn(["bun", "src/cli.ts", ...args], { env, stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { code, out, err };
  }

  test("update-check --json answers the check", async () => {
    publish("v99.0.0");
    const r = await cli(["setup", "update-check", "--json"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out)).toMatchObject({ ok: true, latest: "99.0.0", newer: true, notes: "## Added\n- a thing" });
  });

  test("update-stage --json outside an app says what is wrong, as JSON", async () => {
    publish("v99.0.0");
    const r = await cli(["setup", "update-stage", "--json"]);
    expect(r.code).toBe(1);
    expect(JSON.parse(r.out)).toEqual({ ok: false, error: expect.stringContaining("pass --app") });
  });
});
