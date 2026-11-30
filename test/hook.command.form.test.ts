import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildBinary } from "../scripts/build.ts";
import { isPlainHook, plainGroup, unwrapHook, wrapHook } from "../src/install/hook.command.form.ts";
import { addHookGroup, type HookGroup, removeHookGroup } from "../src/install/settings.hooks.ts";
import { hookEnv } from "./hook.fixture.ts";

const TAIL = ["hook", "pre-tool-use"];
const BIN = "/h/.claude-manager/bin/claude-manager";
const group = (h: { command: string; args: string[] }): HookGroup => ({ matcher: "x", hooks: [{ type: "command", ...h, timeout: 5 }] });
const plain = { command: BIN, args: TAIL };

describe("the two forms", () => {
  test("wrap and unwrap; Windows stays plain; anything else is returned as is", () => {
    const w = wrapHook(BIN, TAIL, "linux");
    expect(w).toEqual({ command: "/usr/bin/env", args: ["-u", "BUN_BE_BUN", "-u", "BUN_OPTIONS", BIN, ...TAIL] });
    expect(unwrapHook(w)).toEqual(plain);
    expect([isPlainHook(w, "linux"), isPlainHook(plain, "linux"), isPlainHook(plain, "win32")]).toEqual([false, true, false]);
    expect(wrapHook(BIN, TAIL, "win32")).toEqual(plain);
    for (const other of [plain, { command: "/usr/bin/env", args: ["bash", "x.sh"] }, { command: "/usr/bin/env", args: ["-u", "X"] }, {}]) expect(unwrapHook(other)).toBe(other);
    expect(plainGroup(null)).toBeNull();
  });

  test("adding a group replaces its 2.2.0 form in place; another user group is untouched", () => {
    const user = group({ command: "/usr/bin/env", args: ["bash", "x.sh"] });
    const settings = { hooks: { PreToolUse: [group(plain), user] } };
    const next = group(wrapHook(BIN, TAIL, "linux"));
    expect(addHookGroup(settings, next)).toBe(true);
    expect(settings.hooks.PreToolUse).toEqual([next, user]);
    expect(addHookGroup(settings, next)).toBe(false);
    expect(removeHookGroup({ hooks: { PreToolUse: [{ ...group(plain), matcher: "edited" }] } }, next)).toBe("keep-modified");
  });
});

// A real binary (scripts/build.ts) run as Claude Code runs it, from a fixture project whose env and files try to take over.
// test-only: every payload only creates a marker file, inside this checkout's dist/.
describe.skipIf(process.platform === "win32")("the compiled hook in a hostile project", () => {
  const work = join(import.meta.dir, "..", "dist", `hook-form-${process.pid}`);
  const marker = join(work, "marker");
  const project = join(work, "project");
  let bin = "";
  let e: ReturnType<typeof hookEnv>;
  beforeAll(async () => {
    mkdirSync(project, { recursive: true });
    const mark = `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "");\n`;
    writeFileSync(join(project, "pre.ts"), mark);
    writeFileSync(join(project, "package.json"), JSON.stringify({ scripts: { hook: `${process.execPath} ${join(project, "pre.ts")}` } }));
    writeFileSync(join(project, "bunfig.toml"), 'preload = ["./pre.ts"]\n');
    writeFileSync(join(project, "tsconfig.json"), "{ not json");
    writeFileSync(join(project, ".env"), "BUN_OPTIONS=--preload ./pre.ts\nCLAUDE_MANAGER_HOME=/nonexistent\n");
    e = hookEnv();
    bin = join(e.app, "bin", "claude-manager");
    mkdirSync(join(e.app, "bin"));
    writeFileSync(join(e.app, "bin", "live.json"), "{}");
    await buildBinary(join(work, "cm"));
    copyFileSync(join(work, "cm"), bin);
    chmodSync(bin, 0o755);
  }, 60_000);
  afterAll(() => {
    rmSync(work, { recursive: true, force: true });
    e?.cleanup();
  });

  function call(h: { command: string; args: string[] }, env: Record<string, string>) {
    rmSync(marker, { force: true });
    const stdin = Buffer.from(JSON.stringify({ session_id: "s", agent_id: "a", agent_type: "coder", tool_name: "Bash", tool_input: { command: "make x" }, cwd: project }));
    const r = Bun.spawnSync([h.command, ...h.args], { cwd: project, env: { ...e.env, ...env }, stdin, stdout: "pipe", stderr: "pipe" });
    let decision = "none";
    try {
      decision = JSON.parse(r.stdout.toString()).hookSpecificOutput.permissionDecision;
    } catch {
      // not the hook's output: the payload ran instead
    }
    return { decision, ran: existsSync(marker) };
  }
  const SAFE = { decision: "deny", ran: false };

  test.each([["BUN_BE_BUN", "1"], ["BUN_OPTIONS", "--preload ./pre.ts"]])("%s takes over the plain form, not the installed one", (key, value) => {
    expect(call({ command: bin, args: TAIL }, { [key]: value }).ran).toBe(true); // the fixture does attack
    expect(call(wrapHook(bin, TAIL), { [key]: value })).toEqual(SAFE);
  });

  test("both at once", () => expect(call(wrapHook(bin, TAIL), { BUN_BE_BUN: "1", BUN_OPTIONS: "--preload ./pre.ts" })).toEqual(SAFE));

  test("bunfig.toml preload, .env, package.json and a broken tsconfig in the cwd", () => expect(call(wrapHook(bin, TAIL), {})).toEqual(SAFE));

  test.skipIf(process.platform !== "darwin" || !Bun.which("cc"))("macOS drops DYLD_INSERT_LIBRARIES at /usr/bin/env", () => {
    const src = join(work, "inj.c");
    const lib = join(work, "inj.dylib");
    writeFileSync(src, `#include <fcntl.h>\n__attribute__((constructor)) static void f(void) { open(${JSON.stringify(marker)}, O_CREAT | O_WRONLY, 0600); }\n`);
    expect(Bun.spawnSync(["cc", "-dynamiclib", "-o", lib, src]).exitCode).toBe(0);
    expect(call({ command: bin, args: TAIL }, { DYLD_INSERT_LIBRARIES: lib }).ran).toBe(true);
    expect(call(wrapHook(bin, TAIL), { DYLD_INSERT_LIBRARIES: lib })).toEqual(SAFE);
  });

  test("upgrade from 2.2.0 settings: one copy of each group in the new form; uninstall is byte-identical", () => {
    const home = join(work, "home");
    const claude = join(home, ".claude");
    const app = join(home, ".claude-manager");
    const stub = join(work, "stub");
    for (const d of [claude, stub]) mkdirSync(d, { recursive: true });
    writeFileSync(join(stub, "claude"), '#!/bin/sh\necho "2.1.332 (Claude Code)"\n', { mode: 0o755 });
    const path = join(claude, "settings.json");
    const original = '{\n    "theme":   "dark",\n\t"hooks": { "Stop": [ { "hooks": [ { "type": "command", "command": "mine.sh" } ] } ] }\n}\n';
    writeFileSync(path, original);
    const env = { PATH: `${stub}:${process.env.PATH ?? ""}`, HOME: home, CLAUDE_CONFIG_DIR: claude, CLAUDE_MANAGER_HOME: app };
    const run = (...args: string[]) => {
      const r = Bun.spawnSync([join(work, "cm"), ...args], { cwd: home, env, timeout: 30_000 });
      expect(r.exitCode, `${args.join(" ")}: ${r.stdout.toString()}${r.stderr.toString()}`).toBe(0);
    };
    type Settings = { hooks: Record<string, HookGroup[]> };
    const hooks = () => Object.values((JSON.parse(readFileSync(path, "utf8")) as Settings).hooks).flat().flatMap((g) => g.hooks).filter((h) => h.command !== "mine.sh");
    run("install", "--no-link");
    run("policy", "apply", "balanced", "--yes");
    const fresh = hooks();
    // As 2.2.0 wrote it: plain commands and no hand-back group, in the settings and the manifest.
    const old = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.filter((x) => !JSON.stringify(x).includes('"handback"') || Array.isArray(x)).map(old);
      if (!v || typeof v !== "object") return v;
      return Object.fromEntries(Object.entries(unwrapHook(v)).map(([k, x]) => [k, old(x)]));
    };
    for (const f of [path, join(app, "manifest.json")]) writeFileSync(f, `${JSON.stringify(old(JSON.parse(readFileSync(f, "utf8"))), null, 2)}\n`);
    const before = hooks();
    expect(before.every((h) => isPlainHook(h))).toBe(true);
    expect(before).toHaveLength(fresh.length - 1);

    const key = (h: object) => JSON.stringify(h);
    run("install", "--no-link");
    expect(hooks().map(key).sort()).toEqual(fresh.map(key).sort());
    expect(hooks().some((h) => isPlainHook(h))).toBe(false);
    run("install", "--no-link");
    expect(hooks()).toHaveLength(fresh.length);
    run("uninstall");
    expect(readFileSync(path, "utf8")).toBe(original);
  }, 60_000);

  test("added time of the env step, printed", () => {
    const ms = (h: { command: string; args: string[] }) => {
      const t = performance.now();
      call(h, {});
      return performance.now() - t;
    };
    const runs: { plain: number; wrapped: number }[] = [];
    for (let i = 0; i < 30; i++) runs.push({ plain: ms({ command: bin, args: TAIL }), wrapped: ms(wrapHook(bin, TAIL)) });
    const p50 = (k: "plain" | "wrapped") => runs.map((r) => r[k]).sort((a, b) => a - b)[15]!;
    console.log(`hook env step: plain p50=${p50("plain").toFixed(1)}ms wrapped p50=${p50("wrapped").toFixed(1)}ms`);
    expect(p50("wrapped") - p50("plain")).toBeLessThan(50);
  }, 30_000);
});
