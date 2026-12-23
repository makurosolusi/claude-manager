import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brainDir, brainFile } from "../src/brain/brain.paths.ts";
import { fitContext, handleLifecycle, SESSION_CONTEXT_MAX_CHARS } from "../src/commands/hook.lifecycle.ts";
import { HOST_SESSION_ENV } from "../src/host/host.owned.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { FOUNDATION, FOUNDATION_MAX } from "../src/roles/foundation.ts";
import { PRESET_ROLES } from "../src/roles/roles.presets.ts";
import { SPAWN_BUDGET_MS, spawnContext } from "../src/roles/spawn.context.ts";
import { hookEnv } from "./hook.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Every manager and every worker gets the foundation, whatever else goes wrong (docs/plans/foundation.md, part A).
const home = useTempHome();
const SID = "11111111-2222-4333-8444-555555555555";
const project = () => realpathSync(mkdtempSync(join(tmpdir(), "cm-found-")));
const contextOf = (out: string): string => (JSON.parse(out).hookSpecificOutput as { additionalContext: string }).additionalContext;
const start = (i: Record<string, unknown>, env: Record<string, string> = {}) => contextOf(handleLifecycle("session-start", { session_id: SID, cwd: project(), agent_type: "manager", ...i }, env, {}));
const worker = (i: Record<string, unknown> = {}) => contextOf(handleLifecycle("subagent-start", { session_id: "s1", agent_id: "a1", agent_type: "coder", cwd: home.home, ...i }, {}, {}));
const times = (text: string) => text.split(FOUNDATION).length - 1;

test("it is short, and lives in one place: no role prompt repeats it", () => {
  expect(FOUNDATION.length).toBeLessThanOrEqual(FOUNDATION_MAX);
  for (const r of PRESET_ROLES) expect([r.name, r.prompt.includes("## Foundation")]).toEqual([r.name, false]);
});

describe("session-start", () => {
  test.each(["startup", "resume", "compact", "clear", "fork"])("a manager gets it once after %s", (source) => {
    expect(times(start({ source }))).toBe(1);
  });

  test("so do Central, a division manager, a plain terminal session and a host session", () => {
    for (const agent_type of ["central", "backend-manager", undefined]) expect([agent_type, times(start({ agent_type, source: "startup" }))]).toEqual([agent_type, 1]);
    expect(times(start({ agent_type: "backend-manager" }, { [HOST_SESSION_ENV]: SID }))).toBe(1);
  });

  test("it is in the tail the size limit never cuts", () => {
    const text = fitContext(["n".repeat(SESSION_CONTEXT_MAX_CHARS * 2)], FOUNDATION);
    expect(text.length).toBeLessThanOrEqual(SESSION_CONTEXT_MAX_CHARS);
    expect(text).toEndWith(FOUNDATION);
  });

  test("a brain that cannot be read costs the notes, never the foundation", () => {
    const cwd = project();
    const key = projectKeyOf(cwd);
    mkdirSync(brainDir(key), { recursive: true });
    mkdirSync(brainFile(key)); // a folder where the notes file belongs: reading it throws
    const text = start({ cwd });
    expect(times(text)).toBe(1);
    expect(text).toContain("You are the manager of");
  });
});

describe("subagent-start", () => {
  test("a preset, a custom, a hired and an unnamed worker get it, also on a second start", () => {
    for (const [n, agent_type] of ["coder", "my-own-role", "market:seo-pro", undefined].entries()) expect([agent_type, times(worker({ agent_id: `w${n}`, agent_type }))]).toEqual([agent_type, 1]);
    expect(times(worker({ agent_id: "w0" }))).toBe(1);
    expect(times(worker({ agent_id: undefined }))).toBe(1);
  });

  test("a worker whose pack timed out or threw keeps it", () => {
    let t = 0;
    const input = { session_id: "s1", agent_id: "a1", agent_type: "coder", cwd: home.home };
    expect(spawnContext(input, {}, FOUNDATION, { clock: () => (t += SPAWN_BUDGET_MS), pack: () => "pack" })).toBe(FOUNDATION);
    expect(spawnContext({ ...input, agent_id: "a2" }, {}, FOUNDATION, { lessons: () => { throw new Error("boom"); } })).toBe(FOUNDATION);
    mkdirSync(join(home.app, "packs"), { recursive: true });
    writeFileSync(join(home.app, "packs", `${projectKeyOf(home.home)}.json`), "{broken");
    expect(times(worker({ agent_id: "a3" }))).toBe(1);
  });
});

test("the real hook entry prints it for a manager and for a worker", async () => {
  const e = hookEnv();
  try {
    for (const [event, extra] of [["session-start", { source: "clear" }], ["subagent-start", { agent_id: "a1" }]] as const) {
      const stdin = new Blob([JSON.stringify({ session_id: SID, cwd: e.project, agent_type: "backend-manager", ...extra })]);
      const p = Bun.spawn([process.execPath, join(import.meta.dir, "../src/cli.ts"), "hook", event], { env: e.env, stdin, stdout: "pipe", stderr: "pipe" });
      expect([event, times(contextOf(await new Response(p.stdout).text()))]).toEqual([event, 1]);
    }
  } finally {
    e.cleanup();
  }
});
