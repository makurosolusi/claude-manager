import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installAgentBrowser, probeAgentBrowser } from "../src/browser/browser.install.ts";

const script = (version: string) => `#!/bin/sh\necho "agent-browser ${version}"\n`;
const sha = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");

let server: ReturnType<typeof Bun.serve>;
let dir: string;
const url = (p: string) => `http://127.0.0.1:${server.port}${p}`;

beforeAll(() => {
  process.env.CLAUDE_MANAGER_UPDATE_TEST = "1"; // lets the release-host check accept this loopback server
  dir = mkdtempSync(join(tmpdir(), "browser-install-"));
  server = Bun.serve({
    port: 0,
    fetch: (req) => {
      const p = new URL(req.url).pathname;
      if (p === "/good") return new Response(script("0.45.1"));
      if (p === "/old") return new Response(script("0.44.0"));
      if (p === "/big") return new Response("x".repeat(500));
      if (p === "/chunked") return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("x".repeat(200))); c.enqueue(new TextEncoder().encode("x".repeat(200))); c.close(); } }));
      if (p === "/stall") return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("x")); } }));
      if (p === "/junk") return new Response("not a program\n");
      return new Response("gone", { status: 404 });
    },
  });
});
afterAll(() => {
  delete process.env.CLAUDE_MANAGER_UPDATE_TEST;
  server.stop(true);
  rmSync(dir, { recursive: true, force: true });
});

describe("installAgentBrowser", () => {
  test("right digest: installed executable that reports the version, no temp left", async () => {
    const target = join(dir, "ok", "agent-browser-0.45.1");
    const got = await installAgentBrowser({ url: url("/good"), sha256: sha(script("0.45.1")), version: "0.45.1", target });
    expect(got).toBe(target);
    expect(statSync(target).mode & 0o111).not.toBe(0);
    expect(await probeAgentBrowser(target)).toBe("0.45.1");
    expect(readdirSync(join(dir, "ok"))).toEqual(["agent-browser-0.45.1"]);
  });
  test("wrong digest: refused, nothing at the target, temp removed", async () => {
    const target = join(dir, "bad", "agent-browser-0.45.1");
    await expect(installAgentBrowser({ url: url("/good"), sha256: "0".repeat(64), version: "0.45.1", target })).rejects.toThrow("checksum mismatch");
    expect(existsSync(target)).toBe(false);
    expect(readdirSync(join(dir, "bad"))).toEqual([]);
  });
  test("wrong digest keeps an existing binary", async () => {
    const target = join(dir, "keep", "agent-browser-0.45.1");
    await installAgentBrowser({ url: url("/good"), sha256: sha(script("0.45.1")), version: "0.45.1", target });
    const before = await Bun.file(target).text();
    await expect(installAgentBrowser({ url: url("/good"), sha256: "f".repeat(64), version: "0.45.1", target })).rejects.toThrow("nothing was changed");
    expect(await Bun.file(target).text()).toBe(before);
  });
  test("right digest but a different --version: refused", async () => {
    const target = join(dir, "old", "agent-browser-0.45.1");
    await expect(installAgentBrowser({ url: url("/old"), sha256: sha(script("0.44.0")), version: "0.45.1", target })).rejects.toThrow("reports version 0.44.0");
    expect(existsSync(target)).toBe(false);
  });
  test("right digest but not runnable: refused", async () => {
    const target = join(dir, "junk", "agent-browser-0.45.1");
    await expect(installAgentBrowser({ url: url("/junk"), sha256: sha("not a program\n"), version: "0.45.1", target })).rejects.toThrow("could not install");
    expect(existsSync(target)).toBe(false);
  });
  test("two concurrent installs both succeed and leave one clean binary", async () => {
    const target = join(dir, "race", "agent-browser-0.45.1");
    const opts = { url: url("/good"), sha256: sha(script("0.45.1")), version: "0.45.1", target };
    const [a, b] = await Promise.all([installAgentBrowser(opts), installAgentBrowser(opts)]);
    expect([a, b]).toEqual([target, target]);
    expect(await probeAgentBrowser(target)).toBe("0.45.1");
    expect(readdirSync(join(dir, "race"))).toEqual(["agent-browser-0.45.1"]);
  });
  test("a host that is not a release host is refused before any request", async () => {
    const target = join(dir, "host", "agent-browser-0.45.1");
    await expect(installAgentBrowser({ url: "https://example.com/x", sha256: "a".repeat(64), version: "0.45.1", target })).rejects.toThrow("not a GitHub release host");
    expect(readdirSync(join(dir, "host"))).toEqual([]);
  });
  test("plain http is refused outside the test flag", async () => {
    const target = join(dir, "redir", "agent-browser-0.45.1");
    process.env.CLAUDE_MANAGER_UPDATE_TEST = "0"; // loopback no longer allowed, so the first URL is refused
    try {
      await expect(installAgentBrowser({ url: url("/good"), sha256: sha(script("0.45.1")), version: "0.45.1", target })).rejects.toThrow("not https");
    } finally {
      process.env.CLAUDE_MANAGER_UPDATE_TEST = "1";
    }
  });
  test("over the size cap: refused by header or by streamed bytes, temp removed", async () => {
    const target = join(dir, "big", "agent-browser-0.45.1");
    const opts = { sha256: "a".repeat(64), version: "0.45.1", target, maxBytes: 100 };
    await expect(installAgentBrowser({ ...opts, url: url("/big") })).rejects.toThrow("byte limit");
    await expect(installAgentBrowser({ ...opts, url: url("/chunked") })).rejects.toThrow("byte limit");
    expect(readdirSync(join(dir, "big"))).toEqual([]);
  });
  test("a stalled download times out and leaves no temp file", async () => {
    const target = join(dir, "slow", "agent-browser-0.45.1");
    await expect(installAgentBrowser({ url: url("/stall"), sha256: "a".repeat(64), version: "0.45.1", target, timeoutMs: 300 })).rejects.toThrow("could not install");
    expect(readdirSync(join(dir, "slow"))).toEqual([]);
  });
  test("the next install sweeps a stale temp file but spares a fresh one", async () => {
    const d = join(dir, "sweep");
    mkdirSync(d, { recursive: true });
    const stale = join(d, ".agent-browser-0.45.1.0123456789ab.tmp");
    const fresh = join(d, ".agent-browser-0.45.1.ba9876543210.tmp");
    writeFileSync(stale, "x");
    writeFileSync(fresh, "y");
    utimesSync(stale, new Date(Date.now() - 2 * 3600_000), new Date(Date.now() - 2 * 3600_000));
    await installAgentBrowser({ url: url("/good"), sha256: sha(script("0.45.1")), version: "0.45.1", target: join(d, "agent-browser-0.45.1") });
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
  });
  test("HTTP error: refused with the status", async () => {
    const target = join(dir, "404", "agent-browser-0.45.1");
    await expect(installAgentBrowser({ url: url("/missing"), sha256: "a".repeat(64), version: "0.45.1", target })).rejects.toThrow("HTTP 404");
  });
});
