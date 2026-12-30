import type { Subprocess } from "bun";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pkg from "../package.json" with { type: "json" };
import { buildBinary } from "../scripts/build.ts";
import type { Overview } from "../src/server/dashboard.types.ts";
import { reapUnder } from "./test.leaks.ts";
import { bestOfRounds, speedLimit, timedRound } from "./perf.limit.ts";

let dir: string;
let bin: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "cm-bin-"));
  bin = join(dir, `claude-manager${process.platform === "win32" ? ".exe" : ""}`);
  await buildBinary(bin); // same path as `bun run build`, so the Tailwind plugin is included
}, 60_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("compiled binary prints version and help", () => {
  const v = Bun.spawnSync([bin, "-v"]);
  // Exit code and stderr in the comparison: a binary that fails to start says why instead of printing nothing.
  expect({ code: v.exitCode, out: v.stdout.toString().trim(), err: v.stderr.toString().slice(0, 2000) }).toEqual({ code: 0, out: pkg.version, err: "" });
  expect(Bun.spawnSync([bin, "--help"]).stdout.toString()).toContain("Usage:");
});

test("compiled guide answers in a fresh home in under 200 ms, without writing there", async () => {
  const home = mkdtempSync(join(tmpdir(), "cm-guide-home-"));
  try {
    const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), CLAUDE_MANAGER_HOME: join(home, ".claude-manager") };
    const limit = speedLimit(200);
    // The best run (q = 0): a loaded machine slows any of them.
    const best = await bestOfRounds(limit, () => timedRound("compiled guide", 5, 0, () => {
      expect(Bun.spawnSync([bin, "guide"], { env, cwd: home }).stdout.toString()).toContain("## Who you are");
    }));
    expect(best).toBeLessThanOrEqual(limit);
    expect(existsSync(join(home, ".claude-manager"))).toBe(false);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("compiled binary reads the page map from the web bundle's route table", () => {
  const pages = JSON.parse(Bun.spawnSync([bin, "open", "--list", "--json"]).stdout.toString()).pages as { page: string; sidebar: string; tabs?: string[] }[];
  expect(pages.find((p) => p.page === "claude")).toMatchObject({ sidebar: "Settings > Claude Code", tabs: expect.arrayContaining(["memory"]) });
});

// The install lifecycle runs the compiled binary against a throwaway HOME and a stub `claude` (never the real one, never real dotfiles).
describe.skipIf(process.platform === "win32")("compiled install, doctor, uninstall", () => {
  test("round-trips settings.json byte for byte", async () => {
    const home = mkdtempSync(join(tmpdir(), "cm-life-home-"));
    try {
      const stubDir = join(home, "stub");
      mkdirSync(stubDir);
      const stub = join(stubDir, "claude");
      writeFileSync(stub, '#!/bin/sh\necho "2.1.332 (Claude Code)"\n', { mode: 0o755 });
      const claude = join(home, ".claude");
      mkdirSync(claude);
      // test-only: odd formatting on purpose; a parse-and-rewrite would not give these bytes back.
      const settingsPath = join(claude, "settings.json");
      writeFileSync(settingsPath, '{\n    "theme":   "dark",\n\t"env": { "KEEP": "1" }\n}\n');
      const snapshot = readFileSync(settingsPath);

      const env = {
        ...(process.env as Record<string, string>),
        HOME: home,
        CLAUDE_CONFIG_DIR: claude,
        CLAUDE_MANAGER_HOME: join(home, ".claude-manager"),
        PATH: `${stubDir}:${process.env.PATH ?? ""}`,
        // A newer real Claude Code on this machine would be picked over the stub, and it is not signed in under this HOME.
        CLAUDE_MANAGER_CLAUDE_BIN: stub,
      };
      const run = (...args: string[]) => Bun.spawnSync([bin, ...args], { env, cwd: home, timeout: 30_000 });

      const installed = run("install");
      expect(installed.exitCode, installed.stderr.toString()).toBe(0);
      expect(readFileSync(settingsPath).equals(snapshot)).toBe(false); // install did write the tier env

      const doctor = run("doctor");
      expect(doctor.exitCode, doctor.stdout.toString() + doctor.stderr.toString()).toBe(0);

      const removed = run("uninstall");
      expect(removed.exitCode, removed.stderr.toString()).toBe(0);
      expect(readFileSync(settingsPath).equals(snapshot)).toBe(true);
    } finally {
      // `install` starts the host and `uninstall` leaves it running (measured). Left alive it keeps writing under `home`, so
      // the temp folder came back after its removal and every run left a host process plus its dirs in TMPDIR.
      await reapUnder(home);
      rmSync(home, { recursive: true, force: true });
    }
  }, 60_000);
});

// test-only: synthetic transcript shaped like Claude Code's JSONL (see test/dashboard.test.ts), never real logs.
function writeTranscript(claudeDir: string) {
  const sid = "dddddddd-0000-0000-0000-000000000004";
  const cwd = "/work/smoke";
  const ts = Date.now() - 60_000;
  const base = { sessionId: sid, cwd, gitBranch: "main", version: "2.5.0" };
  const entries = [
    { ...base, uuid: "u-1", timestamp: new Date(ts).toISOString(), type: "user", promptSource: "typed", message: { role: "user", content: "hi" } },
    {
      ...base,
      uuid: "u-2",
      timestamp: new Date(ts + 1000).toISOString(),
      type: "assistant",
      requestId: "req-s1",
      message: { id: "s1", model: "claude-sonnet-5-5", usage: { input_tokens: 1000, output_tokens: 100 }, content: [], stop_reason: "end_turn" },
    },
  ];
  const dir = join(claudeDir, "projects", cwd.replaceAll("/", "-"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${sid}.jsonl`), entries.map((e) => `${JSON.stringify(e)}\n`).join(""));
}

function freePort(): number {
  const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const { port } = s;
  s.stop(true);
  if (!port) throw new Error("port 0 did not yield a bound port");
  return port;
}

/** Reads stdout until `needle` appears; fails after `ms` instead of sleeping a fixed time. */
async function waitFor(stream: ReadableStream<Uint8Array>, needle: string, ms: number): Promise<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let out = "";
  const deadline = Date.now() + ms;
  try {
    while (!out.includes(needle)) {
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`timed out after ${ms}ms waiting for "${needle}"; stdout: ${out}`);
      const timeout = new Promise<never>((_, rej) => setTimeout(() => rej(new Error(`timed out waiting for "${needle}"; stdout: ${out}`)), left));
      const { value, done } = await Promise.race([reader.read(), timeout]);
      if (done) throw new Error(`process exited before "${needle}"; stdout: ${out}`);
      out += decoder.decode(value, { stream: true });
    }
    return out;
  } finally {
    reader.releaseLock();
  }
}

describe("compiled dashboard", () => {
  let home: string;
  let env: Record<string, string>;
  let proc: Subprocess<"ignore", "pipe", "pipe"> | undefined;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "cm-dash-home-"));
    const claude = join(home, ".claude");
    env = { ...(process.env as Record<string, string>), HOME: home, CLAUDE_CONFIG_DIR: claude, CLAUDE_MANAGER_HOME: join(home, ".claude-manager") };
    writeTranscript(claude);
  });

  afterEach(async () => {
    if (proc) {
      proc.kill("SIGINT");
      const code = await proc.exited;
      proc = undefined;
      expect(code).toBe(process.platform === "win32" ? 130 : 0); // clean shutdown on Ctrl+C; Windows: Bun terminates it with 128 + SIGINT
    }
    rmSync(home, { recursive: true, force: true });
  });

  test(
    "serves UI, bundled CSS, API with host guard, and refuses a busy port",
    async () => {
      const port = freePort();
      const url = `http://127.0.0.1:${port}`;
      proc = Bun.spawn([bin, "dashboard", "--port", String(port)], { env, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
      await waitFor(proc.stdout, `dashboard: http://127.0.0.1:${port}`, 10_000);

      const page = await fetch(`${url}/`);
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toContain('<div id="root">');
      const css = html.match(/href="([^"]+\.css)"/)?.[1];
      expect(css).toStartWith("/assets/app/");
      // The build splits chunks, so the page's script may import a shared one: each must be served too.
      const scripts = [html.match(/<script[^>]+src="([^"]+\.js)"/)![1]!];
      for (const src of scripts) {
        const r = await fetch(new URL(src, `${url}/`));
        expect({ src, status: r.status, type: r.headers.get("content-type") }).toEqual({ src, status: 200, type: expect.stringContaining("javascript") });
        const imports = new Bun.Transpiler({ loader: "js" }).scanImports(await r.text()).filter((i) => i.kind === "import-statement");
        for (const i of imports) if (!scripts.includes(i.path)) scripts.push(i.path);
      }

      // The embedded compressed copies go out as they are.
      for (const encoding of ["br", "gzip"]) {
        const r = await fetch(new URL(scripts[0]!, `${url}/`), { headers: { "accept-encoding": encoding }, decompress: false });
        expect([r.status, r.headers.get("content-encoding"), r.headers.get("cache-control")]).toEqual([200, encoding, expect.stringContaining("immutable")]);
        await r.arrayBuffer();
      }
      expect((await fetch(`${url}/assets/app/chunk-00000000.js`)).status).toBe(404);

      const sheet = await fetch(new URL(css as string, `${url}/`));
      expect(sheet.status).toBe(200);
      expect(await sheet.text()).toContain(".min-h-screen"); // used by src/web/app.tsx

      const res = await fetch(`${url}/api/overview?since=2000-01-01`);
      expect(res.status).toBe(200);
      const o = (await res.json()) as Overview;
      expect(o.total.requests).toBe(1);
      expect(o.total.cost_usd).toBeGreaterThan(0);

      const evil = await fetch(`${url}/api/overview`, { headers: { host: `evil.example:${port}` } });
      expect(evil.status).toBe(403);

      const second = Bun.spawnSync([bin, "dashboard", "--port", String(port)], { env, timeout: 10_000 });
      expect(second.exitCode).not.toBe(0);
      expect(second.stderr.toString()).toContain("in use");
    },
    15_000,
  );
});
