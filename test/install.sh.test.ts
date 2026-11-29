import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assetName } from "../src/update/update.service.ts";

const REPO = "test-owner/claude-manager"; // test-only
const BIN = "#!/bin/sh\necho installed\n"; // test-only
const asset = assetName(); // the script picks the host's asset via uname
const sha = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");

let files: Record<string, string> = {};
let latestTag: string | undefined; // test-only: the tag `/releases/latest` redirects to
let seen: string[] = [];
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const path = new URL(req.url).pathname;
    seen.push(path);
    if (path === `/${REPO}/releases/latest` && latestTag) {
      return new Response(null, { status: 302, headers: { location: `/${REPO}/releases/tag/${latestTag}` } });
    }
    if (path.startsWith(`/${REPO}/releases/tag/`)) return new Response("page");
    const body = files[path];
    return body === undefined ? new Response("not found", { status: 404 }) : new Response(body);
  },
});
afterAll(() => server.stop(true));

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cm-install-sh-"));
  latestTag = "v1.2.3";
  seen = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function serve(prefix: string, sums: string) {
  files = { [`/${REPO}/releases/${prefix}/${asset}`]: BIN, [`/${REPO}/releases/${prefix}/SHA256SUMS`]: sums };
}

async function install(env: Record<string, string> = {}) {
  const proc = Bun.spawn(["sh", "install.sh"], {
    env: {
      PATH: process.env.PATH ?? "",
      HOME: dir,
      CLAUDE_MANAGER_REPO: REPO,
      CLAUDE_MANAGER_RELEASE_DOWNLOAD: `http://127.0.0.1:${server.port}`,
      CLAUDE_MANAGER_INSTALL_DIR: join(dir, "bin"),
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  return { code, out, err, bin: join(dir, "bin", "claude-manager") };
}

test("installs latest verified binary with mode 755 and warns about PATH", async () => {
  serve("download/v1.2.3", `${sha(BIN)}  ${asset}\n`);
  const r = await install();
  expect(r.code).toBe(0);
  expect(readFileSync(r.bin, "utf8")).toBe(BIN);
  expect(statSync(r.bin).mode & 0o777).toBe(0o755);
  expect(r.err).toContain("is not in PATH");
});

test("latest is resolved once: asset and SHA256SUMS both come from that tag, never from latest/download", async () => {
  serve("download/v1.2.3", `${sha(BIN)}  ${asset}\n`);
  const r = await install();
  expect(r.code).toBe(0);
  expect(seen.filter((p) => p === `/${REPO}/releases/latest`)).toHaveLength(1);
  expect(seen.some((p) => p.includes("/latest/download/"))).toBe(false);
  expect(seen).toContain(`/${REPO}/releases/download/v1.2.3/${asset}`);
  expect(seen).toContain(`/${REPO}/releases/download/v1.2.3/SHA256SUMS`);
});

test("fails clearly when latest cannot be resolved", async () => {
  latestTag = undefined;
  files = {};
  const r = await install();
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("could not resolve the latest release");
});

test("pinned version uses /download/vX", async () => {
  serve("download/v1.2.3", `${sha(BIN)} *${asset}\n`);
  const r = await install({ CLAUDE_MANAGER_VERSION: "1.2.3" });
  expect(r.code).toBe(0);
  expect(existsSync(r.bin)).toBe(true);
});

test("checksum mismatch fails and installs nothing", async () => {
  serve("download/v1.2.3", `${sha("tampered")}  ${asset}\n`);
  const r = await install();
  expect(r.code).not.toBe(0);
  expect(r.err).toContain("checksum mismatch");
  expect(existsSync(r.bin)).toBe(false);
});

test("missing release fails with the URL", async () => {
  files = {};
  const r = await install();
  expect(r.code).not.toBe(0);
  expect(r.err).toContain(`/${REPO}/releases/download/v1.2.3/${asset}`);
});
