import type { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { XTERM_PATH, XTERM_URL, XTERM_VERSION } from "../src/server/assets.xterm.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import { exeSuffix } from "../src/install/live.binary.ts";

const PORT = 5757; // test-only
const NO_DB = null as unknown as Database; // test-only: the xterm route never touches the db
const XTERM_FILE = join(import.meta.dir, "..", "node_modules", "@xterm", "xterm", "lib", "xterm.mjs");
const get = (path: string, host = `127.0.0.1:${PORT}`, method = "GET") => handleRequest(new Request(`http://${host}${path}`, { method, headers: { host } }), NO_DB, PORT) as Response;

/** Asserts the response is the byte-identical xterm module with the contract's headers. */
async function expectXterm(res: Response) {
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toContain("text/javascript");
  expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  expect(Buffer.from(await res.arrayBuffer()).equals(Buffer.from(await Bun.file(XTERM_FILE).arrayBuffer()))).toBe(true);
}

describe("GET /assets/xterm.mjs", () => {
  test("serves the module with an immutable cache; the version query is ignored", async () => {
    const installed = (JSON.parse(readFileSync(join(import.meta.dir, "..", "node_modules", "@xterm", "xterm", "package.json"), "utf8")) as { version: string }).version;
    expect(XTERM_VERSION).toBe(installed);
    expect(XTERM_URL).toBe(`${XTERM_PATH}?v=${installed}`);
    await expectXterm(get(XTERM_PATH));
    await expectXterm(get(XTERM_URL));
  });

  test("keeps the Host check and is GET-only", () => {
    expect(get(XTERM_PATH, "evil.example:5757").status).toBe(403);
    expect(get(XTERM_PATH, `127.0.0.1:${PORT}`, "POST").status).toBe(405);
  });
});

// The compiled binary must carry the file: build to the QA path (never dist/claude-manager) and fetch from it.
describe("compiled binary", () => {
  const out = mkdtempSync(join(tmpdir(), "xterm-qa-"));
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  test("embeds xterm.mjs and serves it", async () => {
    const bin = join(out, `claude-manager${exeSuffix()}`); // Bun adds .exe on Windows
    const build = Bun.spawnSync(["bun", "build", "--compile", join(import.meta.dir, "..", "src", "cli.ts"), "--outfile", bin], { cwd: join(import.meta.dir, "..") });
    expect(build.exitCode).toBe(0);
    expect(existsSync(bin)).toBe(true);
    const port = 20000 + Math.floor(Math.random() * 20000);
    const proc = Bun.spawn([bin, "dashboard", "--port", String(port)], { env: { ...process.env, HOME: out, USERPROFILE: out, CLAUDE_MANAGER_HOME: out, CLAUDE_CONFIG_DIR: join(out, ".claude") }, stdout: "ignore", stderr: "ignore" });
    try {
      let res: Response | null = null;
      for (let i = 0; i < 50 && !res; i++) {
        res = await fetch(`http://127.0.0.1:${port}${XTERM_URL}`).catch(() => null);
        if (!res) await Bun.sleep(100);
      }
      expect(res).not.toBeNull();
      await expectXterm(res!);
    } finally {
      proc.kill();
      await proc.exited; // Windows can't delete a running exe: afterAll's rm would fail with EPERM
    }
  }, 120_000);
});
