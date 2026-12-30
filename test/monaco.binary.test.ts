import type { Subprocess } from "bun";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildBinary } from "../scripts/build.ts";
import { exeSuffix } from "../src/install/live.binary.ts";

// Opt-in (BUILD_BINARY_TEST=1): compiles the binary, which takes a while, then proves Monaco is served from the embedded copy.
describe.skipIf(!process.env.BUILD_BINARY_TEST)("compiled binary serves Monaco offline", () => {
  let dir: string;
  let proc: Subprocess<"ignore", "pipe", "pipe">;
  let url: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "cm-monaco-bin-"));
    const bin = join(dir, `claude-manager${exeSuffix()}`); // Bun adds .exe on Windows
    await buildBinary(bin);
    const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
    const port = s.port;
    s.stop(true);
    url = `http://127.0.0.1:${port}`;
    const home = join(dir, "home"); // never the real home
    const env = { ...(process.env as Record<string, string>), HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CLAUDE_MANAGER_HOME: join(home, ".claude-manager") };
    proc = Bun.spawn([bin, "dashboard", "--port", String(port)], { env, cwd: dir, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
    const reader = proc.stdout.getReader();
    let out = "";
    const deadline = Date.now() + 15_000;
    while (!out.includes(`dashboard: ${url}`)) {
      if (Date.now() > deadline) throw new Error(`dashboard did not start; stdout: ${out}`);
      const { value, done } = await reader.read();
      if (done) throw new Error(`dashboard exited early; stdout: ${out}`);
      out += new TextDecoder().decode(value);
    }
    reader.releaseLock();
  }, 180_000);

  afterAll(async () => {
    proc?.kill("SIGINT");
    await proc?.exited;
    rmSync(dir, { recursive: true, force: true });
  });

  test("workspace.monaco.js, the worker and the licences answer 200", async () => {
    const entry = await fetch(`${url}/assets/monaco/workspace.monaco.js`);
    console.log(`GET /assets/monaco/workspace.monaco.js -> ${entry.status} ${entry.headers.get("content-type")}`);
    expect(entry.status).toBe(200);
    expect(entry.headers.get("content-type")).toContain("javascript");
    expect(entry.headers.get("content-encoding")).toBe("br"); // fetch asks for it and unpacks it
    const again = await fetch(`${url}/assets/monaco/workspace.monaco.js`, { headers: { "if-none-match": entry.headers.get("etag")! } });
    expect(again.status).toBe(304);
    for (const name of ["editor.worker.js", "LICENSE.txt", "ThirdPartyNotices.txt"]) expect([name, (await fetch(`${url}/assets/monaco/${name}`)).status]).toEqual([name, 200]);
    expect((await fetch(`${url}/assets/monaco/..%2Fx`)).status).toBe(404);
  });
});
