import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runGroup } from "../src/commands/app.command.ts";
import { installCommand } from "../src/commands/install.command.ts";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { uninstall } from "../src/install/uninstall.service.ts";
import { applyPolicy, ensurePolicy } from "../src/policy/policy.apply.ts";
import { setCell, setProtect } from "../src/policy/policy.service.ts";
import { managerMode } from "../src/policy/preset.facts.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makePresetsModule } from "../src/server/presets.api.ts";
import type { PresetsResponse, PresetView } from "../src/server/presets.types.ts";
import { knownProjectsDb } from "./presets.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const TOKEN = "t".repeat(64); // test-only token
const BASE = "/api/policy/presets";
let db: Database;
let version: string | null = "2.1.400";
const managedPath = () => join(ctx.home, "managed.json");
const userPath = () => join(ctx.claude, "settings.json");
const put = (path: string, v: unknown) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, typeof v === "string" ? v : JSON.stringify(v)); };
const text = () => (existsSync(userPath()) ? readFileSync(userPath(), "utf8") : undefined);
const mode = () => JSON.parse(text()!).permissions?.defaultMode;
const mod = () => makePresetsModule({ managed: () => [managedPath()], version: async () => version });

const get = async (path = BASE) => (await mod().read(db, new URL(`http://127.0.0.1${path}`)))!;
const view = async () => (await (await get()).json()) as PresetsResponse;
async function send(method: string, path: string, body?: unknown, o: { by?: string; etag?: string } = {}) {
  const etag = o.etag ?? (await view()).etag;
  const req = new Request(`http://127.0.0.1:5757${path}`, {
    method, headers: { origin: "http://127.0.0.1:5757", "x-cm-token": TOKEN, "content-type": "application/json", "if-match": etag }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (o.by) markActor(req, o.by);
  const res = await mod().write(req, db, path, { readOnly: false, token: TOKEN }, 5757);
  return { status: res.status, body: (await res.json()) as PresetsResponse & { error?: string } };
}
const use = (id: string, body: unknown = {}, o = {}) => send("PUT", `${BASE}/${id}/use`, body, o);
const undo = (o = {}) => send("POST", `${BASE}/undo`, {}, o);
const custom = (v: PresetsResponse) => v.presets.filter((p) => !p.ready);
async function fresh(settings: unknown = { theme: "dark" }) {
  put(userPath(), settings);
  const log = console.log;
  console.log = () => {};
  try { await installCommand.run([]); } finally { console.log = log; }
}

beforeEach(() => { db = openDb(); version = "2.1.400"; });
afterEach(() => db.close());

describe("the command line", () => {
  const cli = async (...args: string[]) => { const out: string[] = []; expect(await runGroup("preset", args, { out: (t) => void out.push(t), env: {} })).toBe(0); return out.join("\n"); };
  test("preset, preset show and preset list print the active one and the list as text; --json stays JSON", async () => {
    await fresh({ permissions: { defaultMode: "plan" } });
    const out = await cli();
    expect(out).toStartWith("Active: Plan (plan), mode Plan, protection off\n");
    expect(out).toMatch(/^\* plan /m);
    expect(out).toMatch(/^ {2}accept-edits /m);
    for (const args of [["show"], ["list"]]) expect(await cli(...args)).toBe(out);
    for (const args of [["--json"], ["show", "--json"], ["list", "--json"]]) expect(JSON.parse(await cli(...args))).toMatchObject({ ok: true, op: "preset.list", result: { active: "plan" } });
    expect(await cli("show", "plan")).toContain("By itself: Read, explore and write a plan.");
    expect(await cli("show", "plan")).toStartWith("Plan (plan), active\n");
    expect(JSON.parse(await cli("show", "plan", "--json"))).toMatchObject({ op: "preset.show", result: { id: "plan" } });
    await expect(runGroup("preset", ["--frob"], { out: () => {}, env: {} })).rejects.toThrow("preset.list");
    await expect(runGroup("preset", ["frob"], { out: () => {}, env: {} })).rejects.toThrow("unknown preset subcommand");
  });
  test("a preset of your own shows its name, and settings of your own show as such", async () => {
    await fresh();
    await send("POST", BASE, { name: "Review", from: "plan", protect: "ask", overrides: { coder: { push: "deny" } }, use: true });
    expect(await cli()).toMatch(/^Active: Review \(c-/);
    expect(await cli("show", "Review")).toContain("Protection: ask. Set by hand: coder.push=deny.");
    await applyPolicy((c) => ({ ...c, policy: { ...setProtect(c, "ask").policy!, presets: undefined } }));
    expect(await cli()).toStartWith("Active: your own settings, ");
  });
});

describe("what each preset writes", () => {
  const WANT = [["auto", "auto"], ["manual", "default"], ["accept-edits", "acceptEdits"], ["plan", "plan"], ["skip", "bypassPermissions"]] as const;
  for (const [id, want] of WANT) {
    test(`${id}: the mode and nothing else, and undo and uninstall give the bytes back`, async () => {
      const original = '{\n    "theme":   "dark"\n}\n';
      await fresh(original);
      const before = text();
      const r = await use(id, { confirm: true });
      expect([r.status, r.body.active, mode()]).toEqual([200, id, want]);
      const { permissions, ...rest } = JSON.parse(text()!);
      expect([permissions, rest]).toEqual([{ defaultMode: want }, JSON.parse(before!)]);
      expect((await loadConfig()).policy).toMatchObject({ protect: "off", overrides: {} });
      expect((await undo()).status).toBe(200);
      expect(text()).toBe(before);
      await use(id, { confirm: true });
      await uninstall(resolveTarget("user"));
      expect(text()).toBe(original);
    });
  }
  test("over the owner's own mode: undo and uninstall put theirs back", async () => {
    const original = '{"permissions":{"allow":["Bash(ls)"],"defaultMode":"acceptEdits"}}';
    await fresh(original);
    const before = text();
    await use("plan");
    expect(mode()).toBe("plan");
    await undo();
    expect(text()).toBe(before);
    await use("auto");
    await uninstall(resolveTarget("user"));
    expect(text()).toBe(original);
  });
  test("skip needs the confirmation, and names the risk", async () => {
    await fresh();
    const r = await use("skip");
    expect([r.status, mode()]).toEqual([409, undefined]);
    expect(r.body.error).toContain("can change or delete anything");
  });
  test("an agent switches presets, but never skip permissions on, not even by undo or an edit", async () => {
    await fresh();
    const by = { by: "manager:m1" };
    expect((await use("plan", {}, by)).status).toBe(200);
    expect((await use("skip", { confirm: true }, by)).body.error).toContain("Only the owner");
    expect((await send("POST", BASE, { name: "Fast", mode: "bypassPermissions", use: true, confirm: true }, by)).status).toBe(409);
    await use("skip", { confirm: true });
    await use("plan");
    expect((await undo(by)).body.error).toContain("Only the owner");
    expect(mode()).toBe("plan");
    expect((await undo()).status).toBe(200);
    expect(mode()).toBe("bypassPermissions");
  });
  test("an old etag is refused", async () => {
    await fresh();
    const { etag } = await view();
    await use("plan");
    expect((await use("auto", {}, { etag })).status).toBe(412);
  });
});

describe("the owner's own choice", () => {
  test("a fresh install is on Auto and writes no mode", async () => {
    await fresh();
    expect([(await view()).active, mode()]).toEqual(["auto", undefined]);
    expect((await loadConfig()).policy!.presets).toEqual({ active: { id: "auto" }, custom: [] });
  });
  for (const [set, id] of [["plan", "plan"], ["manual", "manual"], ["bypassPermissions", "skip"], ["dontAsk", null]] as const) {
    test(`${set} set before install is shown as ${id ?? "your settings"} and kept`, async () => {
      await fresh({ permissions: { defaultMode: set } });
      expect([(await view()).active, mode()]).toEqual([id, set]);
      expect((await loadConfig()).policy!.presets).toBeUndefined();
      await ensurePolicy();
      expect(mode()).toBe(set);
    });
  }
  test("a 3.0 policy gains no preset on update, and its hand-set cells read as the owner's settings", async () => {
    await fresh();
    const c = await loadConfig();
    await saveConfig({ ...c, policy: { enabled: true, protect: "off", scope: "user", overrides: { coder: { web: "deny" } } } });
    await ensurePolicy();
    expect((await loadConfig()).policy!.presets).toBeUndefined();
    expect((await view()).active).toBeNull();
    expect(managerMode(ctx.home, (await loadConfig()).policy, () => [])).toBeUndefined();
  });
  test("a mode changed by hand after a pick is never overwritten; a new pick takes it as the one to go back to", async () => {
    await fresh();
    await use("plan");
    put(userPath(), { ...JSON.parse(text()!), permissions: { defaultMode: "acceptEdits" } });
    expect((await view()).active).toBe("accept-edits");
    await ensurePolicy();
    expect(mode()).toBe("acceptEdits");
    expect((await loadConfig()).policy!.presets!.active).toBeUndefined();
    await use("plan");
    await undo();
    expect(mode()).toBe("acceptEdits");
  });
  test("reinstalling keeps the picked preset, unless a mode was set meanwhile", async () => {
    await fresh();
    await use("plan");
    await uninstall(resolveTarget("user"));
    await fresh();
    expect([mode(), (await view()).active]).toEqual(["plan", "plan"]);
    await uninstall(resolveTarget("user"));
    await fresh({ permissions: { defaultMode: "auto" } });
    expect(mode()).toBe("auto");
  });
  test("switching keeps hand-set protection and cells as a preset", async () => {
    await fresh();
    await applyPolicy((c) => setCell(setProtect(c, "ask"), "coder", "web", "deny"));
    expect((await view()).active).toBeNull();
    const r = await use("plan");
    expect(custom(r.body)).toMatchObject([{ name: "My settings", protect: "ask", overrides: { coder: { web: "deny" } } }]);
    expect(r.body.current).toMatchObject({ protect: "off", overrides: {} });
    await undo();
    expect((await loadConfig()).policy).toMatchObject({ protect: "ask", overrides: { coder: { web: "deny" } } });
  });

  // The owner's 3.0.1 report, step by step: each "by itself" change is one of these, not a stale writer.
  test("protection set on a ready preset leaves no preset active; picking it again turns protection off and keeps a My settings copy", async () => {
    await fresh();
    await use("skip", { confirm: true });
    await send("POST", BASE, { name: "My settings", mode: "plan", protect: "ask" });
    await applyPolicy((c) => setProtect(c, "manager"));
    expect((await view()).active).toBeNull(); // the Active marker goes: a ready preset means protection off
    const r = await use("skip", { confirm: true });
    expect([r.body.active, r.body.current.protect]).toEqual(["skip", "off"]); // protection flips to Off
    expect(custom(r.body).map((p) => [p.name, p.protect])).toEqual([["My settings", "ask"], ["My settings 2", "manager"]]); // a deleted copy "reappears"
  });
});

describe("what this machine allows", () => {
  const managed = (v: unknown) => put(managedPath(), v);
  const disabled = (v: PresetsResponse) => v.presets.filter((p) => p.disabled).map((p) => p.id);
  test("a managed mode wins, says so, and only its card can be picked", async () => {
    await fresh();
    managed({ permissions: { defaultMode: "plan" } });
    const v = await view();
    expect(disabled(v)).toEqual(["auto", "manual", "accept-edits", "skip"]);
    expect(v.notes.join()).toContain("Your organization set the starting mode to Plan");
    expect((await use("manual")).status).toBe(409);
    expect(readFileSync(managedPath(), "utf8")).toBe(JSON.stringify({ permissions: { defaultMode: "plan" } }));
  });
  test("disableBypassPermissionsMode and disableAutoMode disable their card with the reason", async () => {
    await fresh();
    managed({ permissions: { disableBypassPermissionsMode: "disable" }, disableAutoMode: "disable" });
    const v = await view();
    expect(disabled(v)).toEqual(["auto", "skip"]);
    expect(v.presets.find((p) => p.id === "skip")!.disabled).toContain("your organization");
    expect((await use("skip", { confirm: true })).body.error).toContain("disableBypassPermissionsMode");
  });
  test("Auto unavailable is one line, and picking it never fails", async () => {
    await fresh({ model: "claude-sonnet-4-5" });
    expect((await view()).notes).toEqual(["Auto isn't available here: your model claude-sonnet-4-5 doesn't support it. Sessions you open start in Manual."]);
    expect([(await use("auto")).status, mode()]).toEqual([200, "auto"]); // Claude Code itself falls back to Manual
    version = "2.0.5";
    const r = await use("auto");
    expect([r.status, mode(), r.body.active]).toEqual([200, "default", "auto"]); // it can't read "auto"
    expect(r.body.notes[0]).toContain("Claude Code 2.0.5 is too old");
    version = null;
    expect((await use("auto")).status).toBe(200);
  });
  test("a version where Auto is built in on some plans only says how to set it", async () => {
    await fresh();
    version = "2.1.240";
    expect((await view()).notes.join()).toContain("only on some plans");
  });
  test("projects that set their own mode are listed, with what Claude Code does; their files are never touched", async () => {
    await fresh();
    const { db: seeded, cwd } = knownProjectsDb(ctx.home);
    db.close();
    db = seeded;
    put(join(cwd, ".claude", "settings.json"), { permissions: { defaultMode: "acceptEdits" } });
    put(join(cwd, ".claude", "settings.local.json"), { permissions: { defaultMode: "auto" } });
    expect((await view()).projects.map((p) => p.effect)).toEqual(["Sessions there start in Accept edits.", "Claude Code ignores Auto set there and uses its built-in default."]);
    await use("plan");
    expect(JSON.parse(readFileSync(join(cwd, ".claude", "settings.local.json"), "utf8"))).toEqual({ permissions: { defaultMode: "auto" } });
  });
  test("a manager starts in the preset's mode; a project's own mode and a managed switch-off win", async () => {
    await fresh();
    const cwd = join(ctx.home, "work");
    const at = async () => managerMode(cwd, (await loadConfig()).policy, () => [managedPath()]);
    expect(await at()).toBe("auto");
    await use("skip", { confirm: true });
    expect(await at()).toBe("bypassPermissions");
    put(join(cwd, ".claude", "settings.json"), { permissions: { defaultMode: "plan" } });
    expect(await at()).toBe("plan");
    put(join(cwd, ".claude", "settings.json"), { permissions: { defaultMode: "bypassPermissions" } });
    expect(await at()).toBe("bypassPermissions"); // ignored there: the owner's own pick
    put(join(cwd, ".claude", "settings.json"), {});
    managed({ permissions: { disableBypassPermissionsMode: "disable" } });
    expect(await at()).toBe("default");
  });
  test("auto and skip in a project or local file are ignored for managers: the user's mode stays", async () => {
    await fresh();
    await use("plan");
    const cwd = join(ctx.home, "work");
    const at = async () => managerMode(cwd, (await loadConfig()).policy, () => [managedPath()]);
    for (const file of ["settings.json", "settings.local.json"]) {
      for (const m of ["auto", "bypassPermissions"]) {
        put(join(cwd, ".claude", file), { permissions: { defaultMode: m } });
        expect([file, m, await at()]).toEqual([file, m, "plan"]);
      }
    }
    put(join(cwd, ".claude", "settings.json"), { permissions: { defaultMode: "acceptEdits" } });
    expect(await at()).toBe("acceptEdits"); // the local file's skip doesn't hide the project's own mode
  });
  test("a picked mode that left the user file leaves managers on the host's own default", async () => {
    await fresh();
    const at = async () => managerMode(ctx.home, (await loadConfig()).policy, () => [managedPath()]);
    for (const id of ["skip", "accept-edits"]) {
      await use(id, { confirm: true });
      put(userPath(), { theme: "dark" });
      expect([id, await at()]).toEqual([id, undefined]);
    }
    await use("accept-edits");
    put(userPath(), { permissions: { defaultMode: "plan" } });
    expect(await at()).toBeUndefined(); // set by hand since
  });
  test("a project-scope install can't set a user mode and says why", async () => {
    await fresh();
    const c = await loadConfig();
    await saveConfig({ ...c, policy: { enabled: true, protect: "off", scope: "project", projectDir: ctx.home, overrides: {} } });
    expect((await view()).why).toContain("one project only");
    expect((await use("plan")).status).toBe(409);
  });
});

describe("custom presets", () => {
  const make = (body: Record<string, unknown>) => send("POST", BASE, body);
  test("create from current, duplicate, edit, rename, delete, each with undo", async () => {
    await fresh();
    const made = await make({ name: " Review ", mode: "plan", protect: "ask", overrides: { coder: { push: "deny" } }, notes: "n", use: true });
    expect([made.status, mode()]).toEqual([200, "plan"]);
    const { id } = custom(made.body)[0]!;
    expect(made.body.active).toBe(id);
    expect((await loadConfig()).policy).toMatchObject({ protect: "ask", overrides: { coder: { push: "deny" } } });
    const dup = await make({ name: "Review copy", from: "review" });
    expect(custom(dup.body)[1]).toMatchObject({ name: "Review copy", mode: "plan", protect: "ask", overrides: { coder: { push: "deny" } } });
    expect(dup.body.active).toBe(id);
    const edited = await send("PATCH", `${BASE}/${id}`, { name: "Careful", mode: "acceptEdits", protect: "off", overrides: {}, notes: "" });
    expect([edited.body.active, mode(), edited.body.current.protect]).toEqual([id, "acceptEdits", "off"]);
    expect(custom(edited.body)[0]!.notes).toBeUndefined();
    await undo();
    expect([mode(), custom(await view())[0]!.name]).toEqual(["plan", "Review"]);
    expect((await undo()).body.error).toContain("Nothing to undo");
    const gone = await send("DELETE", `${BASE}/${encodeURIComponent("Review copy")}`);
    expect(custom(gone.body).map((p: PresetView) => p.name)).toEqual(["Review"]);
    await undo();
    expect(custom(await view())).toHaveLength(2);
  });
  test("deleting the active one switches to Auto; undo brings it back, active", async () => {
    await fresh();
    const { id } = custom((await make({ name: "Mine", mode: "dontAsk", protect: "manager", use: true })).body)[0]!;
    const gone = await send("DELETE", `${BASE}/${id}`);
    expect([gone.body.active, mode(), gone.body.current.protect]).toEqual(["auto", "auto", "off"]);
    const back = await undo();
    expect([back.body.active, mode(), back.body.current.protect]).toEqual([id, "dontAsk", "manager"]);
  });
  test("protect and policy set go into the active custom preset, and end a pending undo", async () => {
    await fresh();
    const { id } = custom((await make({ name: "Mine", mode: "plan", use: true })).body)[0]!;
    await applyPolicy((c) => setCell(setProtect(c, "ask"), "coder", "web", "deny"));
    const v = await view();
    expect([v.active, v.can_undo]).toEqual([id, false]);
    expect(custom(v)[0]).toMatchObject({ protect: "ask", overrides: { coder: { web: "deny" } } });
    await use("auto");
    await use(id);
    expect((await loadConfig()).policy).toMatchObject({ protect: "ask", overrides: { coder: { web: "deny" } } });
  });
  test("bad input is refused by field, nothing written", async () => {
    await fresh();
    await make({ name: "Mine" });
    const before = JSON.stringify(await loadConfig());
    const bad: [Record<string, unknown>, string][] = [
      [{}, "name: Give it a name"], [{ name: "  " }, "name: Give it a name"], [{ name: "x".repeat(41) }, "at most 40"], [{ name: "mine" }, "already used"], [{ name: "PLAN" }, "already used"], [{ name: "a/b" }, "without a slash"],
      [{ name: "a", mode: "yolo" }, "mode: use one of"], [{ name: "a", protect: "x" }, "protect: use one of"], [{ name: "a", notes: "x".repeat(501) }, "notes"], [{ name: "a", overrides: { ghost: { push: "deny" } } }, "unknown policy row"],
      [{ name: "a", overrides: { coder: { push: "maybe" } } }, "bad decision"], [{ name: "a", extra: 1 }, 'unknown field "extra"'], [{ name: "a", from: "ghost" }, 'no preset "ghost"'], [{ name: "a", use: "yes" }, "use: expected true or false"],
    ];
    for (const [body, want] of bad) {
      const r = await make(body);
      expect([JSON.stringify(body), r.status >= 400 && r.status < 500, r.body.error]).toEqual([JSON.stringify(body), true, expect.stringContaining(want)]);
    }
    expect((await send("PATCH", `${BASE}/plan`, { name: "x" })).body.error).toContain("can't be changed");
    expect((await send("DELETE", `${BASE}/auto`)).status).toBe(409);
    expect((await send("DELETE", `${BASE}/ghost`)).status).toBe(404);
    expect(JSON.stringify(await loadConfig())).toBe(before);
  });
  test("show names one preset", async () => {
    await fresh();
    expect(await (await get(`${BASE}/plan`)).json()).toMatchObject({ id: "plan", active: false, never: expect.stringContaining("approve the plan") });
    expect((await get(`${BASE}/ghost`)).status).toBe(404);
  });
});
