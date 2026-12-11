import { describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { detect, listeningPorts, parseListen, readScripts, staticEntryOf } from "../src/server/workspace.detect.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
let n = 0;
const dir = (files: Record<string, string>) => {
  const root = join(ctx.home, `d${n++}`);
  mkdirSync(root, { recursive: true });
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(join(root, f, ".."), { recursive: true });
    writeFileSync(join(root, f), body);
  }
  return realpathSync(root);
};
const pkg = (scripts: Record<string, string>) => JSON.stringify({ scripts });

describe("scripts", () => {
  test("runner comes from the lockfile; order is dev, start, serve, preview", () => {
    const scripts = { preview: "vite preview", build: "tsc", dev: "vite", start: "node server.js" };
    expect(readScripts(dir({ "package.json": pkg(scripts), "bun.lock": "" }))).toEqual([
      { name: "dev", run: "bun run dev", hmr: true },
      { name: "start", run: "bun run start", hmr: false },
      { name: "preview", run: "bun run preview", hmr: false },
    ]);
    expect(readScripts(dir({ "package.json": pkg({ dev: "x" }), "bun.lockb": "" }))[0]!.run).toBe("bun run dev");
    expect(readScripts(dir({ "package.json": pkg({ dev: "x" }), "pnpm-lock.yaml": "" }))[0]!.run).toBe("pnpm run dev");
    expect(readScripts(dir({ "package.json": pkg({ dev: "x" }), "yarn.lock": "" }))[0]!.run).toBe("yarn dev");
    expect(readScripts(dir({ "package.json": pkg({ dev: "x" }), "package-lock.json": "" }))[0]!.run).toBe("npm run dev");
    expect(readScripts(dir({ "package.json": pkg({ dev: "x" }) }))[0]!.run).toBe("npm run dev");
  });

  test("hmr for vite and next (also through flags), not for a plain node server", () => {
    const s = readScripts(dir({ "package.json": pkg({ dev: "next dev --turbopack", start: "NODE_ENV=dev vite --port 3000", serve: "node app.js", preview: "serve ." }) }));
    expect(Object.fromEntries(s.map((x) => [x.name, x.hmr]))).toEqual({ dev: true, start: true, serve: false, preview: false });
    const prod = readScripts(dir({ "package.json": pkg({ dev: "x", start: "next start", preview: "vite preview --port 1" }) }));
    expect(prod.map((x) => x.hmr)).toEqual([false, false, false]);
  });

  test("no package.json, no scripts and a broken one are all empty", () => {
    expect(readScripts(dir({}))).toEqual([]);
    expect(readScripts(dir({ "package.json": "{}" }))).toEqual([]);
    expect(readScripts(dir({ "package.json": "{nope" }))).toEqual([]);
  });
});

test("static entry prefers the top index.html", () => {
  expect(staticEntryOf(dir({ "index.html": "", "dist/index.html": "" }))).toBe("index.html");
  expect(staticEntryOf(dir({ "build/index.html": "" }))).toBe("build/index.html");
  expect(staticEntryOf(dir({ "a.txt": "" }))).toBeNull();
});

describe("listening ports", () => {
  const fixture = ["p101", "cnode", "n*:5173", "n[::1]:5173", "p202", "cpython3", "n127.0.0.1:8000", "p303", "cOther", "n*:9000", ""].join("\n");

  test("parses lsof output, collapsing v4 and v6 of one process", () => {
    expect(parseListen(fixture)).toEqual([
      { port: 5173, pid: 101, name: "node" },
      { port: 8000, pid: 202, name: "python3" },
      { port: 9000, pid: 303, name: "Other" },
    ]);
    expect(parseListen("")).toEqual([]);
  });

  test("a real listener of this process is found by lsof, and dropped when it is the dashboard itself", async () => {
    if (process.platform === "win32") return;
    const s = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("x") });
    try {
      const root = realpathSync(process.cwd());
      expect((await listeningPorts(root, -1)).some((p) => p.port === s.port && p.pid === process.pid)).toBe(true);
      expect((await listeningPorts(root)).some((p) => p.port === s.port)).toBe(false);
      expect((await listeningPorts(dir({}), -1)).some((p) => p.port === s.port)).toBe(false); // cwd is outside that folder
    } finally {
      s.stop(true);
    }
  });

  test("detect puts the three parts together", async () => {
    const root = dir({ "package.json": pkg({ dev: "vite" }), "index.html": "" });
    expect(await detect(root, async () => [{ port: 5173, pid: 1, name: "node" }])).toEqual({
      scripts: [{ name: "dev", run: "npm run dev", hmr: true }],
      staticEntry: "index.html",
      ports: [{ port: 5173, pid: 1, name: "node" }],
    });
  });
});
