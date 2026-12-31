import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { uninstall } from "../src/install/uninstall.service.ts";
import { ensurePolicy, PROTECTION_LINE } from "../src/policy/policy.apply.ts";
import type { PermissionMode, PolicyConfig } from "../src/policy/policy.types.ts";
import { type FactDeps, managerMode, settingsMode, usableMode } from "../src/policy/preset.facts.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makePresetsModule } from "../src/server/presets.api.ts";
import type { PresetsResponse } from "../src/server/presets.types.ts";
import { useTempHome } from "./test.home.ts";

// The mode an install or update starts agents in when nobody picked one: skip, or what asks least on this computer.

const ctx = useTempHome();
const TOKEN = "t".repeat(64); // test-only token
const BASE = "/api/policy/presets";
const SKIP_LINE = `${PROTECTION_LINE.off}\nAgents work without asking. Change it: claude-manager preset use auto`;
const FALLBACK_LINE = `${PROTECTION_LINE.off}\nAgents ask as little as this computer allows.`;
const ORIGINAL = '{\n    "theme":   "dark"\n}\n'; // odd formatting on purpose

const userPath = () => join(ctx.claude, "settings.json");
const managedPath = () => join(ctx.home, "managed.json");
const put = (path: string, v: unknown) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, typeof v === "string" ? v : JSON.stringify(v)); };
const text = () => readFileSync(userPath(), "utf8");
const mode = () => JSON.parse(text()).permissions?.defaultMode;
const policy = async () => (await loadConfig()).policy!;
const active = async () => (await policy()).presets?.active;
const setPolicy = async (p: Partial<PolicyConfig>) => saveConfig({ ...(await loadConfig()), policy: { enabled: true, protect: "off", scope: "user", overrides: {}, ...p } });

let facts: FactDeps;
const NORMAL = { uid: () => 501, version: async () => "2.1.400" };
const update = (over: FactDeps = {}) => ensurePolicy({ ...facts, ...over });
async function fresh(settings: unknown = ORIGINAL, over: FactDeps = {}) {
  put(userPath(), settings);
  await install(resolveTarget("user"), await loadConfig());
  return update(over);
}
/** An install as an older version left it: no mode written, `p` in config.json. */
async function older(p: Partial<PolicyConfig> = {}, settings: unknown = ORIGINAL) {
  put(userPath(), settings);
  await install(resolveTarget("user"), await loadConfig());
  await setPolicy(p);
}

let db: Database;
beforeEach(() => { db = openDb(); facts = { ...NORMAL, managed: () => [managedPath()] }; });
afterEach(() => db.close());
const mod = () => makePresetsModule(facts);
const view = async () => (await (await mod().read(db, new URL(`http://127.0.0.1${BASE}`)))!.json()) as PresetsResponse;
async function send(method: string, path: string, o: { by?: string; etag?: string; body?: object } = {}) {
  const req = new Request(`http://127.0.0.1:5757${path}`, { method, headers: { origin: "http://127.0.0.1:5757", "x-cm-token": TOKEN, "content-type": "application/json", ...(o.etag ? { "if-match": o.etag } : {}) }, body: JSON.stringify(o.body ?? {}) });
  if (o.by) markActor(req, o.by);
  const res = await mod().write(req, db, path, { readOnly: false, token: TOKEN }, 5757);
  return { status: res.status, body: (await res.json()) as PresetsResponse & { error?: string } };
}
const change = async (method: string, path: string, o: { by?: string; body?: object } = {}) => send(method, path, { ...o, etag: (await view()).etag });
const seen = (by?: string) => send("POST", `${BASE}/seen`, by ? { by } : {});

describe("a new install", () => {
  test("starts without asking and says so; uninstall gives the bytes back", async () => {
    expect(await fresh()).toBe(SKIP_LINE);
    expect([mode(), await active()]).toEqual(["bypassPermissions", { id: "skip", mode: "bypassPermissions", told: "fresh" }]);
    expect(await view()).toMatchObject({ active: "skip", told: "fresh" });
    expect(await update()).toBe(PROTECTION_LINE.off); // said once
    expect((await active())!.told).toBe("fresh"); // until the owner has seen it
    await uninstall(resolveTarget("user"));
    expect(text()).toBe(ORIGINAL);
  });

  test("a mode the owner already set stays, and nothing is told", async () => {
    expect(await fresh({ permissions: { defaultMode: "plan" } })).toBe(PROTECTION_LINE.off);
    expect([mode(), (await policy()).presets, (await view()).told]).toEqual(["plan", { custom: [] }, undefined]);
    put(userPath(), { ...JSON.parse(text()), permissions: {} }); // deleted by hand later: still the owner's doing
    expect(await update()).toBe(PROTECTION_LINE.off);
    expect([mode(), (await policy()).presets]).toEqual([undefined, { custom: [] }]);
  });
});

describe("an update", () => {
  for (const [name, presets] of [["without presets", undefined], ["on an Auto nobody picked", { active: { id: "auto" }, custom: [] }]] as const) {
    test(`moves a policy ${name}, once`, async () => {
      await older(presets ? { presets: structuredClone(presets) as never } : {});
      expect(await update()).toBe(SKIP_LINE);
      expect([mode(), await active()]).toEqual(["bypassPermissions", { id: "skip", mode: "bypassPermissions", told: "moved" }]);
      const before = [text(), JSON.stringify(await loadConfig())];
      expect(await update()).toBe(PROTECTION_LINE.off);
      expect([text(), JSON.stringify(await loadConfig())]).toEqual(before);
    });
  }

  test("keeps the owner's own presets when it moves", async () => {
    const custom = [{ id: "c-1", name: "Mine", mode: "plan" as const, overrides: {} }];
    await older({ presets: { active: { id: "auto" }, custom } });
    await update();
    expect((await policy()).presets).toMatchObject({ active: { id: "skip" }, custom });
  });

  for (const [id, m] of [["auto", "auto"], ["manual", "default"], ["plan", "plan"], ["accept-edits", "acceptEdits"]] as const) {
    test(`never moves a picked ${id}`, async () => {
      await fresh();
      await change("PUT", `${BASE}/${id}/use`);
      expect(await update()).toBe(PROTECTION_LINE.off);
      expect([mode(), await active()]).toEqual([m, { id, mode: m }]);
      expect((await view()).told).toBeUndefined();
    });
  }

  for (const m of ["auto", "manual", "plan"]) {
    test(`never moves a mode written by hand (${m})`, async () => {
      await older({ presets: { active: { id: "auto" }, custom: [] } }, { permissions: { defaultMode: m } });
      await update();
      expect([mode(), await active()]).toEqual([m, undefined]);
      put(userPath(), { ...JSON.parse(text()), permissions: {} }); // cleared by hand later: still the owner's doing
      await update();
      expect([mode(), await active()]).toEqual([undefined, undefined]);
    });
  }

  test("back to Auto after the move stays Auto", async () => {
    await older();
    await update();
    await change("PUT", `${BASE}/auto/use`);
    await update();
    expect([mode(), await active()]).toEqual(["auto", { id: "auto", mode: "auto" }]);
  });

  test("undo that lands on the old Auto stores it as a pick; undo back to skip tells nothing", async () => {
    await older({ presets: { active: { id: "auto" }, custom: [] } });
    await change("PUT", `${BASE}/plan/use`);
    expect((await change("POST", `${BASE}/undo`)).body.active).toBe("auto");
    expect([mode(), await active()]).toEqual(["auto", { id: "auto", mode: "auto" }]);
    await update();
    expect(mode()).toBe("auto");
    await uninstall(resolveTarget("user"));
    await setPolicy({});
    await fresh();
    await change("PUT", `${BASE}/plan/use`);
    await change("POST", `${BASE}/undo`);
    expect(await active()).toEqual({ id: "skip", mode: "bypassPermissions" });
  });

  const HOUR = 3_600_000;
  const at = (ms: number) => new Date(Date.now() + ms).toISOString();
  const KEPT: [string, () => Partial<PolicyConfig>][] = [
    ["protection ask", () => ({ protect: "ask" })],
    ["protection manager", () => ({ protect: "manager" })],
    ["cells set by hand", () => ({ overrides: { coder: { web: "deny" } } })],
    ["a sleep that has something to restore", () => ({ sleep: { since: at(-HOUR), until: at(HOUR), projectDir: ctx.home, maxContinues: 1, restore: { scope: { projectDir: ctx.home } } } })],
  ];
  for (const [name, p] of KEPT) {
    test(`${name}: nothing moves`, async () => {
      await older(p());
      const line = await update();
      expect(line).not.toContain("Agents");
      expect([mode(), (await policy()).presets]).toEqual([undefined, undefined]);
    });
  }
  test("a policy that is switched off, or lives in one project: nothing moves", async () => {
    await older({ enabled: false });
    await update();
    expect([mode(), (await policy()).presets]).toEqual([undefined, undefined]);
    const dir = join(ctx.home, "repo");
    mkdirSync(join(dir, ".git"), { recursive: true });
    await install(resolveTarget("project", dir), await loadConfig());
    await setPolicy({ scope: "project", projectDir: dir });
    await update();
    expect([mode(), (await policy()).presets]).toEqual([undefined, undefined]);
    expect(JSON.parse(readFileSync(join(dir, ".claude", "settings.json"), "utf8")).permissions?.defaultMode).toBeUndefined();
  });
});

describe("a computer that refuses skip", () => {
  const ROOT = { uid: () => 0 };
  test("root: Auto, with no mode written, and the reason on the card", async () => {
    expect(await fresh(ORIGINAL, ROOT)).toBe(FALLBACK_LINE);
    expect([mode(), await active()]).toEqual([undefined, { id: "auto" }]);
    facts = { ...facts, ...ROOT };
    expect((await view()).blocked.bypassPermissions).toBe("Claude Code refuses this for the root account.");
    expect(await update()).toBe(PROTECTION_LINE.off);
  });
  test("root with an old Claude Code or a model without Auto: Accept edits, not a silent Manual", async () => {
    expect(await fresh(ORIGINAL, { ...ROOT, version: async () => "2.0.5" })).toBe(FALLBACK_LINE);
    expect([mode(), await active()]).toEqual(["acceptEdits", { id: "accept-edits", mode: "acceptEdits" }]);
    await uninstall(resolveTarget("user"));
    await saveConfig({ ...(await loadConfig()), policy: undefined });
    await fresh({ model: "claude-sonnet-4-5" }, ROOT);
    expect(mode()).toBe("acceptEdits");
  });
  test("disableBypassPermissionsMode, by the user or an organization: Auto, or Accept edits when Auto is off too", async () => {
    await fresh({ permissions: { disableBypassPermissionsMode: "disable" } });
    expect([mode(), await active()]).toEqual([undefined, { id: "auto" }]);
    put(managedPath(), { permissions: { disableBypassPermissionsMode: "disable" }, disableAutoMode: "disable" });
    await update();
    expect([mode(), await active()]).toEqual(["acceptEdits", { id: "accept-edits", mode: "acceptEdits" }]);
  });
  test("an organization that allows none of the three: no mode written", async () => {
    put(managedPath(), { permissions: { defaultMode: "plan" } });
    expect(await fresh()).toBe(PROTECTION_LINE.off);
    expect([mode(), (await policy()).presets]).toEqual([undefined, undefined]);
  });
});

describe("the mode a chat or terminal starts in", () => {
  const NEW = { version: "2.1.400", managed: () => [managedPath()] };
  const as = <T>(uid: number, f: () => T): T => {
    const spy = spyOn(process, "getuid").mockReturnValue(uid);
    try { return f(); } finally { spy.mockRestore(); }
  };
  const start = (m: PermissionMode | undefined, o = {}) => usableMode(ctx.home, m, { ...NEW, ...o });

  test("a normal account keeps every mode, and none stays none", () => {
    for (const m of ["bypassPermissions", "auto", "default", undefined] as const) expect(as(501, () => start(m))).toBe(m);
  });
  test("root: bypass becomes Auto, or Accept edits where Auto can't run; other modes stay", () => {
    expect(as(0, () => start("bypassPermissions"))).toBe("auto");
    expect(as(0, () => start("bypassPermissions", { version: "2.0.5" }))).toBe("acceptEdits");
    expect(as(0, () => start("bypassPermissions", { model: "claude-sonnet-4-5" }))).toBe("acceptEdits");
    expect(as(0, () => start("plan"))).toBe("plan");
    expect(as(0, () => start(undefined))).toBeUndefined();
    put(userPath(), { permissions: { defaultMode: "bypassPermissions" } });
    expect(as(0, () => start(undefined))).toBe("auto"); // the settings themselves name a mode Claude Code would refuse
  });
  test("switched off in the settings, and an organization's own mode wins", () => {
    put(managedPath(), { permissions: { disableBypassPermissionsMode: "disable" } });
    expect(start("bypassPermissions")).toBe("auto");
    put(managedPath(), { permissions: { disableBypassPermissionsMode: "disable" }, disableAutoMode: "disable" });
    expect(start("bypassPermissions")).toBe("acceptEdits");
    put(managedPath(), { permissions: { defaultMode: "plan" } });
    expect(start("bypassPermissions")).toBe("plan");
  });
  test("the preset's mode and the mode shown for the settings follow the same rule", async () => {
    await fresh({ model: "claude-sonnet-4-5" });
    const p = await policy();
    expect(as(501, () => managerMode(ctx.home, p, NEW))).toBe("bypassPermissions");
    expect(as(0, () => [managerMode(ctx.home, p, NEW), settingsMode(ctx.home, NEW)])).toEqual(["acceptEdits", "acceptEdits"]);
  });
  test("root: the chat's own model and version decide the fallback; an Auto that was picked or never written stays", async () => {
    await fresh();
    const skip = await policy();
    const on = (p: PolicyConfig, o = {}) => as(0, () => managerMode(ctx.home, p, { ...NEW, ...o }));
    const old = { model: "claude-sonnet-4-5" };
    expect([on(skip), on(skip, old), on(skip, { version: "2.0.5" })]).toEqual(["auto", "acceptEdits", "acceptEdits"]);
    expect(as(0, () => settingsMode(ctx.home, { ...NEW, ...old }))).toBe("acceptEdits");
    await change("PUT", `${BASE}/auto/use`);
    expect(on(await policy(), old)).toBe("auto");
    put(userPath(), ORIGINAL);
    expect(on({ ...skip, presets: { active: { id: "auto" }, custom: [] } }, old)).toBe("auto");
  });

  for (const [name, uid, preset, want] of [["no preset: no mode argument", 501, undefined, null], ["skip", 501, "bypassPermissions", "bypassPermissions"], ["skip as root", 0, "bypassPermissions", "auto"]] as const) {
    test(`a terminal with ${name}`, async () => {
      const cwd = join(ctx.home, "proj");
      mkdirSync(cwd, { recursive: true });
      const rec = {
        id: crypto.randomUUID(), cwd, projectKey: cwd, brainKey: cwd, agent: "manager", mode: "terminal", pinned: false, status: "suspended", claudeVersion: "2.1.400",
        transcriptPath: null, createdAt: new Date().toISOString(), lastEventAt: null, pid: null, exit: null, restarts: [],
      } as ManagerRecord;
      let cmd: string[] = [];
      const reg = new ManagerRegistry({
        claudeBin: ["claude"], approvals: new Approvals({ timeoutMin: 0, audit: () => null }), env: {}, onEvent: () => {}, settings: { ...MANAGERS_DEFAULTS }, loadSnapshot: () => null,
        save: () => {}, state: { version: 1, managers: [rec], pins: {} }, log: () => undefined, permissionMode: () => preset,
        ptySpawn: (c) => { cmd = c; throw new Error("stop here"); }, // only the arguments matter
      });
      const spy = spyOn(process, "getuid").mockReturnValue(uid);
      try { await expect(reg.resume(rec.id)).rejects.toThrow("stop here"); } finally { spy.mockRestore(); }
      expect(cmd).toContain("--session-id");
      const i = cmd.indexOf("--permission-mode");
      expect(i < 0 ? null : cmd[i + 1]!).toBe(want);
    });
  }
});

describe("the notice", () => {
  test("the owner closes it, twice is fine, and no update brings it back; an agent is refused", async () => {
    await fresh();
    const by = await seen("manager:m1");
    expect([by.status, by.body.error]).toEqual([409, expect.stringContaining("Only the owner")]);
    expect((await view()).told).toBe("fresh");
    const settings = text();
    for (let i = 0; i < 2; i++) {
      const r = await seen();
      expect([r.status, r.body.active, "told" in r.body]).toEqual([200, "skip", false]);
    }
    await update();
    expect("told" in (await view())).toBe(false);
    expect([await active(), text()]).toEqual([{ id: "skip", mode: "bypassPermissions" }, settings]);
  });
  const WRITES: [string, [string, string, object?][]][] = [
    ["picking skip again", [["PUT", `${BASE}/skip/use`]]],
    ["making a preset and undoing it", [["POST", BASE, { name: "Mine" }], ["POST", `${BASE}/undo`]]],
    ["using a copy of skip", [["POST", BASE, { name: "Mine", use: true }]]],
  ];
  for (const [name, calls] of WRITES) {
    test(`${name}: an agent leaves it, the owner ends it`, async () => {
      await fresh();
      const all = async (by?: string) => {
        for (const [method, path, body] of calls) expect((await change(method, path, { by, body })).status).toBe(200);
        return (await view()).told;
      };
      expect(await all("manager:m1")).toBe("fresh");
      await uninstall(resolveTarget("user"));
      await saveConfig({ ...(await loadConfig()), policy: undefined });
      await fresh();
      expect(await all()).toBeUndefined();
    });
  }
  test("an agent that switches to another mode ends it", async () => {
    await fresh();
    expect((await change("PUT", `${BASE}/plan/use`, { by: "manager:m1" })).status).toBe(200);
    expect([(await view()).told, (await active())!.told]).toEqual([undefined, undefined]);
  });
  test("a mode set by hand since ends it", async () => {
    await fresh();
    put(userPath(), { ...JSON.parse(text()), permissions: { defaultMode: "plan" } });
    expect(await view()).toMatchObject({ active: "plan" });
    expect("told" in (await view())).toBe(false);
  });
  test("the scratch home is the only one written", () => expect(existsSync(ctx.home) && userPath().startsWith(ctx.home)).toBe(true));
});
