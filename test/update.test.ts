import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pkg from "../package.json" with { type: "json" };
import { releaseUrlProblem } from "../src/update/update.config.ts";
import { createProgress } from "../src/update/update.progress.ts";
import { assetName, compareVersions, fetchLatestTag, installRelease, isCompiledBinary, type ReleaseSource } from "../src/update/update.service.ts";
import { expectMode, posixOnly } from "./test.platform.ts";

process.env.CLAUDE_MANAGER_UPDATE_TEST = "1"; // test-only: lets the fake release server on loopback http be used
const REPO = "test-owner/claude-manager"; // test-only
const NEW_TAG = "v99.0.0"; // test-only
const ASSET = "claude-manager-linux-x64";
const NEW_BIN = "#!/bin/sh\necho 99.0.0\n"; // test-only: a stand-in release that reports NEW_TAG's version

const sha = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");

// Fake GitHub: routes are swapped per test via `files`.
let files: Record<string, string> = {};
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(req) {
    const body = files[new URL(req.url).pathname];
    return body === undefined ? new Response("not found", { status: 404 }) : new Response(body);
  },
});
afterAll(() => server.stop(true));
const base = `http://127.0.0.1:${server.port}`;
const src: ReleaseSource = { repo: REPO, api: base, download: base };
const latestPath = `/repos/${REPO}/releases/latest`;
const dl = (name: string) => `/${REPO}/releases/download/${NEW_TAG}/${name}`;

function publish(tag: string, sums = `${sha(NEW_BIN)}  ${ASSET}\n`, bin = NEW_BIN) {
  files = { [latestPath]: JSON.stringify({ tag_name: tag }), [dl(ASSET)]: bin, [dl("SHA256SUMS")]: sums };
}

describe("compareVersions", () => {
  test("orders by patch, minor, major", () => {
    expect(compareVersions("0.1.1", "0.1.0")).toBe(1);
    expect(compareVersions("0.1.9", "0.2.0")).toBe(-1);
    expect(compareVersions("1.0.0", "0.99.99")).toBe(1);
    expect(compareVersions("0.10.0", "0.9.0")).toBe(1); // numeric, not lexical
    expect(compareVersions("3.10.0", "3.9.0")).toBe(1);
  });
  test("equal and v prefix", () => {
    expect(compareVersions("v0.1.0", "0.1.0")).toBe(0);
    expect(compareVersions("v1.2.3", "v1.2.4")).toBe(-1);
  });
  test("rejects non-semver", () => {
    expect(() => compareVersions("1.2", "1.2.0")).toThrow("invalid version");
  });
});

describe("release sources", () => {
  const withoutFlag = <T>(fn: () => T): T => {
    delete process.env.CLAUDE_MANAGER_UPDATE_TEST;
    try {
      return fn();
    } finally {
      process.env.CLAUDE_MANAGER_UPDATE_TEST = "1";
    }
  };

  test("only https on GitHub's release hosts; loopback only under the test flag", () => {
    for (const ok of ["https://api.github.com/repos/a/b/releases/latest", "https://github.com/a/b/releases/download/v1.0.0/x", "https://release-assets.githubusercontent.com/x", "https://objects.githubusercontent.com/x"]) {
      expect(withoutFlag(() => releaseUrlProblem(ok))).toBeUndefined();
    }
    expect(withoutFlag(() => releaseUrlProblem("http://github.com/a"))).toBe("http://github.com is not https");
    expect(withoutFlag(() => releaseUrlProblem("https://evil.example/a"))).toBe("evil.example is not a GitHub release host");
    expect(withoutFlag(() => releaseUrlProblem(`${base}/x`))).toBe(`http://127.0.0.1:${server.port} is not https`);
    expect(releaseUrlProblem(`${base}/x`)).toBeUndefined();
    expect(releaseUrlProblem("http://evil.example/x")).toBe("http://evil.example is not https"); // the flag allows loopback only
  });

  test("http is refused before anything is fetched without the test flag", async () => {
    publish(NEW_TAG);
    await withoutFlag(() => expect(fetchLatestTag(src)).rejects.toThrow(`refusing to fetch ${base}${latestPath}: http://127.0.0.1:${server.port} is not https`));
  });

  test("a redirect that ends on another host is refused", async () => {
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      const res = new Response(JSON.stringify({ tag_name: NEW_TAG }));
      Object.defineProperty(res, "url", { value: "https://evil.example/latest" }); // test-only: where a redirect ended
      return res;
    }) as unknown as typeof fetch;
    try {
      await expect(fetchLatestTag(src)).rejects.toThrow("it redirected to https://evil.example/latest, and evil.example is not a GitHub release host");
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("assetName / isCompiledBinary", () => {
  test("maps platform and arch", () => {
    expect(assetName("darwin", "arm64")).toBe("claude-manager-darwin-arm64");
    expect(assetName("darwin", "x64")).toBe("claude-manager-darwin-x64");
    expect(assetName("linux", "x64")).toBe("claude-manager-linux-x64");
    expect(assetName("linux", "arm64")).toBe("claude-manager-linux-arm64");
    expect(assetName("win32", "x64")).toBe("claude-manager-windows-x64.exe");
    expect(assetName("win32", "arm64")).toBe("claude-manager-windows-arm64.exe");
  });
  test("unsupported platform/arch throws", () => {
    expect(() => assetName("win32", "ia32")).toThrow("no release binary for win32-ia32");
    expect(() => assetName("freebsd", "x64")).toThrow("no release binary for freebsd-x64");
    expect(() => assetName("linux", "ia32")).toThrow("no release binary for linux-ia32");
  });
  test("bun runtime is not a compiled binary", () => {
    expect(isCompiledBinary("/usr/local/bin/bun")).toBe(false);
    expect(isCompiledBinary("/opt/bun/BUN.EXE")).toBe(false);
    expect(isCompiledBinary("/home/u/.local/bin/claude-manager")).toBe(true);
  });
});

// The stand-in releases are #!/bin/sh scripts, which Windows cannot run; the Windows swap itself (replaceExecutable,
// --version probe) runs on compiled stand-ins in live.binary.test.ts.
const shRelease = posixOnly("#!/bin/sh stand-in releases").test;

describe("release download", () => {
  let dir: string;
  let target: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "cm-update-"));
    target = join(dir, "claude-manager");
    writeFileSync(target, "old", { mode: 0o755 });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("fetchLatestTag reads tag_name", async () => {
    publish(NEW_TAG);
    expect(await fetchLatestTag(src)).toBe(NEW_TAG);
  });

  shRelease("reports steps and a bar while downloading", async () => {
    publish(NEW_TAG);
    let out = "";
    const ui = createProgress({ write: (s) => (out += s) }, true, false, () => 0);
    await installRelease(NEW_TAG, target, ASSET, src, ui);
    expect(out).toContain(`Downloading ${ASSET} (0.0 MB)\n`);
    expect(out).toContain("\r[##########] 100%");
    expect(out.indexOf("Verifying checksum…")).toBeLessThan(out.indexOf("Installing…"));
    expect(readFileSync(target, "utf8")).toBe(NEW_BIN);
  });

  test("a stream that errors mid-way leaves no temp file and ends the bar line", async () => {
    publish(NEW_TAG);
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      if (!url.endsWith(ASSET)) return realFetch(url);
      const body = new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode("partial"));
        },
        pull(c) {
          c.error(new Error("connection reset")); // test-only
        },
      });
      return new Response(body, { headers: { "content-length": "100" } });
    }) as typeof fetch;
    try {
      let out = "";
      const ui = createProgress({ write: (s) => (out += s) }, true, false, () => 0);
      await expect(installRelease(NEW_TAG, target, ASSET, src, ui)).rejects.toThrow(`download of ${ASSET} (${NEW_TAG}) failed: connection reset`);
      expect(out.endsWith("\n")).toBe(true);
      expect(readdirSync(dir)).toEqual(["claude-manager"]);
      expect(readFileSync(target, "utf8")).toBe("old");
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("404 names the URL and status", async () => {
    files = {};
    const p = fetchLatestTag(src);
    await expect(p).rejects.toThrow(`GET ${base}${latestPath} failed: HTTP 404`);
  });

  shRelease("installs verified binary atomically with mode 755", async () => {
    publish(NEW_TAG);
    await installRelease(NEW_TAG, target, ASSET, src);
    expect(readFileSync(target, "utf8")).toBe(NEW_BIN);
    expectMode(target, 0o755);
  });

  shRelease("a verified download that does not run, or reports another version, never replaces the target", async () => {
    for (const bin of ["#!/bin/sh\nexit 3\n", "#!/bin/sh\necho 98.0.0\n"]) {
      publish(NEW_TAG, `${sha(bin)}  ${ASSET}\n`, bin);
      await expect(installRelease(NEW_TAG, target, ASSET, src)).rejects.toThrow("the old binary was kept");
      expect(readFileSync(target, "utf8")).toBe("old");
      expect(readdirSync(dir)).toEqual(["claude-manager"]); // the tmp file is gone
    }
    publish(NEW_TAG, `${sha("#!/bin/sh\necho 98.0.0\n")}  ${ASSET}\n`, "#!/bin/sh\necho 98.0.0\n");
    await expect(installRelease(NEW_TAG, target, ASSET, src)).rejects.toThrow(`reports version 98.0.0, not ${NEW_TAG}`);
  });

  test("sha mismatch throws and leaves target untouched", async () => {
    publish(NEW_TAG, `${sha("something else")}  ${ASSET}\n`);
    await expect(installRelease(NEW_TAG, target, ASSET, src)).rejects.toThrow("checksum mismatch");
    expect(readFileSync(target, "utf8")).toBe("old");
  });

  test("asset missing from SHA256SUMS or server throws, target untouched", async () => {
    publish(NEW_TAG, `${sha(NEW_BIN)}  claude-manager-darwin-arm64\n`);
    await expect(installRelease(NEW_TAG, target, ASSET, src)).rejects.toThrow(`${ASSET} is not listed`);
    publish(NEW_TAG);
    delete files[dl(ASSET)];
    await expect(installRelease(NEW_TAG, target, ASSET, src)).rejects.toThrow(`${base}${dl(ASSET)} failed: HTTP 404`);
    expect(readFileSync(target, "utf8")).toBe("old");
  });
});

describe("update command (via env overrides)", () => {
  let home: string;
  beforeEach(() => (home = mkdtempSync(join(tmpdir(), "cm-home-"))));
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  // Async spawn: spawnSync would block this process's event loop and the fake server with it.
  async function cli(args: string[]) {
    const env = { ...process.env, HOME: home, CLAUDE_MANAGER_REPO: REPO, CLAUDE_MANAGER_RELEASE_API: base, CLAUDE_MANAGER_RELEASE_DOWNLOAD: base };
    const proc = Bun.spawn(["bun", "src/cli.ts", ...args], { env, stdout: "pipe", stderr: "pipe" });
    const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { code, out, err };
  }

  test("--check reports up to date", async () => {
    publish(`v${pkg.version}`);
    const r = await cli(["update", "--check"]);
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe(`up to date (${pkg.version})`);
  });

  test("--check reports newer release", async () => {
    publish(NEW_TAG);
    const r = await cli(["update", "--check"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(`99.0.0 available (current ${pkg.version})`);
  });

  test("--check: a prerelease or odd latest tag means no update, not an error", async () => {
    files = { [latestPath]: JSON.stringify({ tag_name: "v99.0.0-beta.1" }) };
    const r = await cli(["update", "--check"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("v99.0.0-beta.1 is not a plain version (x.y.z); nothing to update");
  });

  test("update from source refuses and suggests git pull", async () => {
    publish(NEW_TAG);
    const r = await cli(["update"]);
    expect(r.code).toBe(1);
    expect(r.err).toContain("git pull");
  });
});
