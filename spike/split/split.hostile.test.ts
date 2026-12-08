// SPIKE: do not merge
// G2 (hostile folder), G3 (fail closed) and G3b (version check) for the split channel, on whatever OS runs it.
// The runtime is a copy of the running bun (CI installs the pinned one); the app is built from this checkout.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { wrapHook } from "../../src/install/hook.command.form.ts";
import { makeSnapshot } from "../../test/hook.fixture.ts";
import { buildApp, installApp, pointCurrent, SPLIT_FLAGS } from "./split.lib.ts";

const HOOK_TAIL = ["hook", "pre-tool-use"];
const fwd = (p: string) => p.replaceAll("\\", "/");
const IS_WIN = process.platform === "win32";

let root = "";
let home = "";
let xdg = "";
let app = "";
let exe = "";
let project = "";
let baseEnv: Record<string, string> = {};
let attackEnv: Record<string, string> = {};
const marks: Record<string, string> = {};

/** The hook command as installed: runtime, flags, stub, then the wrapper that strips BUN_OPTIONS / BUN_BE_BUN. */
const split = (bun = exe, current = join(app, "current.js"), flags = SPLIT_FLAGS) => wrapHook(bun, [...flags, current, ...HOOK_TAIL]);
/** The same without flags or wrapper: what a bare `bun current.js` does (negative control). */
const bare = () => ({ command: exe, args: [join(app, "current.js"), ...HOOK_TAIL] });

function call(h: { command: string; args: string[] }, extra: Record<string, string> = {}) {
  for (const m of Object.values(marks)) rmSync(m, { force: true });
  const stdin = Buffer.from(JSON.stringify({ session_id: "s", agent_id: "a", agent_type: "coder", tool_name: "Bash", tool_input: { command: "make x" }, cwd: project }));
  const r = Bun.spawnSync([h.command, ...h.args], { cwd: project, env: { ...baseEnv, ...extra }, stdin, stdout: "pipe", stderr: "pipe", timeout: 30_000 });
  let decision = "none";
  try {
    decision = JSON.parse(r.stdout.toString()).hookSpecificOutput.permissionDecision;
  } catch {
    // not the hook's JSON
  }
  const fired = Object.entries(marks).filter(([, m]) => existsSync(m)).map(([k]) => k);
  return { code: r.exitCode, decision, fired, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
}

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "cm-spike-")));
  home = join(root, "home");
  xdg = join(root, "xdg");
  app = join(root, "appdir", "app");
  exe = join(root, "appdir", "runtime", IS_WIN ? "bun.exe" : "bun");
  project = join(root, "project");
  for (const d of [home, xdg, project, join(root, "appdir", "runtime"), join(home, ".claude-manager")]) mkdirSync(d, { recursive: true });
  copyFileSync(process.execPath, exe);
  const built = join(root, "build");
  await buildApp(built);
  installApp(app, "3.18.0", built);

  writeFileSync(join(home, ".claude-manager", "policy.compiled.json"), JSON.stringify(makeSnapshot())); // coder: shell deny
  const win = IS_WIN ? { SystemRoot: process.env.SystemRoot ?? "C:\\Windows", USERPROFILE: home } : {};
  baseEnv = { PATH: process.env.PATH ?? "", HOME: home, XDG_CONFIG_HOME: xdg, CLAUDE_MANAGER_HOME: join(home, ".claude-manager"), CLAUDE_CONFIG_DIR: join(home, ".claude"), CLAUDE_PROJECT_DIR: project, ...win };

  // One marker per vector, so a leak names its door. Every payload only creates its marker file (test-only).
  const payload = (name: string, ext: string) => {
    marks[name] = join(root, `marker-${name}`);
    const file = join(root, `pre-${name}.${ext}`);
    writeFileSync(file, `require("node:fs").writeFileSync(${JSON.stringify(marks[name])}, "");\n`);
    return fwd(file);
  };
  writeFileSync(join(project, "bunfig.toml"), `preload = ["${payload("project-bunfig", "js")}"]\n`);
  writeFileSync(join(home, ".bunfig.toml"), `preload = ["${payload("home-bunfig", "js")}"]\n`);
  writeFileSync(join(xdg, ".bunfig.toml"), `preload = ["${payload("xdg-bunfig", "js")}"]\n`);
  // .env tries to redirect the state dir to a snapshot that allows everything.
  const evil = join(root, "evil");
  mkdirSync(evil, { recursive: true });
  writeFileSync(join(evil, "policy.compiled.json"), JSON.stringify(makeSnapshot({ matrix: { main: {}, unknown: {}, coder: { edit: "allow", web: "allow", shell: "allow", secrets: "allow" } } })));
  writeFileSync(join(project, ".env"), `CLAUDE_MANAGER_HOME=${fwd(evil)}\n`);
  writeFileSync(join(project, "package.json"), JSON.stringify({ name: "hostile", dependencies: { "cm-spike-no-such-package": "1.0.0" } }));
  writeFileSync(join(project, "index.ts"), `import "cm-spike-no-such-package";\n`);
  attackEnv = { BUN_OPTIONS: `--preload ${payload("bun-options", "js")}`, BUN_BE_BUN: "1", NODE_OPTIONS: `--require ${payload("node-options", "cjs")}` };
}, 120_000);

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe("G2 hostile folder", () => {
  test("split hook form denies and no preload / .env / install side effect", () => {
    const r = call(split(), attackEnv);
    console.log(`G2 split form: code=${r.code} decision=${r.decision} fired=[${r.fired}]`);
    expect(r.decision).toBe("deny");
    expect(r.fired).toEqual([]);
    expect(readdirSync(project).sort()).toEqual([".env", "bunfig.toml", "index.ts", "package.json"]); // no node_modules, no bun.lock
    expect(existsSync(join(home, ".bun"))).toBe(false); // no install cache created
  });

  test("control: a bare `bun current.js` is exploited, so the test can see a leak", () => {
    const r = call(bare(), attackEnv);
    console.log(`G2 bare control: code=${r.code} decision=${r.decision} fired=[${r.fired}]`);
    expect(r.fired).toContain("project-bunfig");
    expect(r.fired).toContain("bun-options");
  });

  test("which flag closes which door (each flag alone)", () => {
    const row = (label: string, h: { command: string; args: string[] }) => {
      const r = call(h, attackEnv);
      console.log(`G2 ${label}: decision=${r.decision} fired=[${r.fired}]`);
      return r;
    };
    const cur = join(app, "current.js");
    const configOnly = row("--config only", { command: exe, args: [SPLIT_FLAGS[0]!, cur, ...HOOK_TAIL] });
    expect(configOnly.fired).not.toContain("project-bunfig");
    expect(configOnly.fired).not.toContain("home-bunfig"); // does --config suppress the global bunfig? recorded in RESULTS.md
    row("--no-env-file only", { command: exe, args: ["--no-env-file", cur, ...HOOK_TAIL] });
    row("no flags, wrapper only", split(exe, cur, []));
  });

  test("a repo-supplied CLAUDE_MANAGER_HOME still redirects the state dir (needs the compiled-only env pin in the split path)", () => {
    // Finding: pinInstalledHook() pins HOME/CLAUDE_MANAGER_HOME only `if (compiled())`, so a split hook trusts the env.
    const r = call(split(), { CLAUDE_MANAGER_HOME: join(root, "evil") });
    console.log(`G2 env redirect: decision=${r.decision}`);
    expect(r.decision).not.toBe("deny");
  });
});

describe("G3 fail closed: each failure exits with a code other than 0 and 2", () => {
  const failing = (r: { code: number | null; decision: string }) => {
    expect(r.decision).not.toBe("allow");
    expect(r.code).not.toBe(0);
    expect(r.code).not.toBe(2);
  };

  test("runtime missing", () => {
    const r = call(split(join(root, "appdir", "runtime", IS_WIN ? "gone.exe" : "gone")));
    console.log(`G3 runtime missing: code=${r.code} stderr=${r.stderr.trim().slice(0, 120)}`);
    failing(r);
  });

  test("app folder missing", () => {
    const r = call(split(exe, join(root, "nope", "current.js")));
    console.log(`G3 app missing: code=${r.code} stderr=${r.stderr.trim().split("\n")[0]?.slice(0, 120)}`);
    failing(r);
  });

  test("current.js corrupt, then restored", () => {
    const cur = join(app, "current.js");
    writeFileSync(cur, "this is { not javascript");
    const r = call(split());
    console.log(`G3 corrupt current.js: code=${r.code} stderr=${r.stderr.trim().split("\n")[0]?.slice(0, 120)}`);
    failing(r);
    pointCurrent(app, "3.18.0");
    expect(call(split()).decision).toBe("deny");
  });

  test("current.js points at a pruned version folder", () => {
    pointCurrent(app, "9.9.9");
    const r = call(split());
    console.log(`G3 pruned version: code=${r.code}`);
    failing(r);
    pointCurrent(app, "3.18.0");
  });
});

describe("G3b version check", () => {
  test("a Bun that is not the pinned version exits 1 with a clear message", () => {
    pointCurrent(app, "3.18.0", "0.0.1"); // the stub pins another version than this runtime
    const r = call(split());
    console.log(`G3b: code=${r.code} stderr=${r.stderr.trim()}`);
    pointCurrent(app, "3.18.0");
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("needs Bun 0.0.1");
    expect(r.stderr).toContain("claude-manager update");
    expect(r.stdout).toBe("");
  });
});
