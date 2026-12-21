import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { editableKind, whyNotEditable } from "../src/claude/settings.keys.ts";
import { LEAF_TYPES, SETTING_SPECS } from "../src/claude/settings.schema.ts";
import { etagOf } from "../src/claude/text.file.ts";
import { makeClaudeSettingsModule } from "../src/server/claude.settings.api.ts";
import type { SettingsView } from "../src/server/claude.types.ts";
import { controlFor, draftError, draftOf, specFor, valueOf } from "../src/web/lib/claude.setting.control.ts";
import { CLAUDE_DEFAULT, SETTINGS_CATALOG, defaultHint, optionLabel, unsetText } from "../src/web/lib/claude.settings.catalog.ts";
import { markActor } from "../src/server/access.guard.ts";
import { BASE, get, makeProject, PORT, put, RW, TOKEN, write } from "./claude.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome(); // a temp HOME: the real ~/.claude/settings.json is never touched
const userPath = () => join(ctx.claude, "settings.json");
const mod = () => makeClaudeSettingsModule({ managed: () => [] });
const etag = (path: string) => etagOf(readFileSync(path, "utf8"));
const patch = (body: unknown, tag: string) => write(mod(), makeProject(ctx.home).db, "PATCH", "/api/claude/settings", body, { headers: { "if-match": tag } });
const onDisk = () => JSON.parse(readFileSync(userPath(), "utf8")) as Record<string, unknown>;

describe("catalog types", () => {
  test("every catalog key has a type and a documented default or null (unset); enums list options, numbers a range", () => {
    for (const [key, e] of Object.entries(SETTINGS_CATALOG)) {
      expect({ key, typed: ["boolean", "enum", "number", "string", "string-list", "map", "json"].includes(e.type) }).toEqual({ key, typed: true });
      expect({ key, hasDefault: e.default !== undefined }).toEqual({ key, hasDefault: true });
      if (e.type === "enum") expect(e.options?.length).toBeGreaterThan(0);
      if (e.type === "number") expect(e.min! < e.max!).toBe(true);
    }
    expect(Object.keys(SETTING_SPECS).sort()).toEqual(Object.keys(SETTINGS_CATALOG).sort());
  });

  test("known defaults read in plain words", () => {
    expect(SETTINGS_CATALOG["sandbox.enabled"]).toMatchObject({ type: "boolean", default: false });
    expect(SETTINGS_CATALOG["permissions.defaultMode"]!.options).toContain("acceptEdits");
    expect(unsetText("autoMemoryEnabled", SETTINGS_CATALOG["autoMemoryEnabled"]!)).toBe("On by default");
    expect(unsetText("sandbox.enabled", SETTINGS_CATALOG["sandbox.enabled"]!)).toBe("Off by default");
    expect(unsetText("theme", SETTINGS_CATALOG["theme"]!)).toBe("Follows your system (default)");
    expect(unsetText("autoUpdatesChannel", SETTINGS_CATALOG["autoUpdatesChannel"]!)).toBe("Latest (default)");
    expect(unsetText("model", SETTINGS_CATALOG["model"]!)).toBe(CLAUDE_DEFAULT);
    expect(unsetText("alwaysThinkingEnabled", SETTINGS_CATALOG["alwaysThinkingEnabled"]!)).toBe("Extended thinking stays on");
    // A set value equal to its default says it once; a different one names the default.
    expect(defaultHint("sandbox.enabled", SETTINGS_CATALOG["sandbox.enabled"]!, false)).toBeNull();
    expect(defaultHint("sandbox.enabled", SETTINGS_CATALOG["sandbox.enabled"]!, true)).toBe("Off by default");
  });

  test("no default, note or option label shows raw values, true/false, unset or jargon", () => {
    const texts = Object.entries(SETTINGS_CATALOG).flatMap(([k, s]) => [unsetText(k, s), defaultHint(k, s, Symbol()) ?? "", ...(s.options ?? []).map((o) => optionLabel(k, o) ?? o)]);
    for (const t of texts) expect(t).not.toMatch(/\b(?:true|false|unset|Not set|bypassPermissions|acceptEdits|dontAsk|xhigh|first-run|surface)\b|Default:/);
    expect(optionLabel("permissions.defaultMode", "bypassPermissions")).toBe("Skip all permission prompts");
  });

  test("hooks, statusLine and command helpers stay read-only with a reason", () => {
    for (const k of ["hooks", "statusLine", "apiKeyHelper", "extraKnownMarketplaces"]) expect(SETTING_SPECS[k]!.readOnly).toBeTruthy();
    expect([...LEAF_TYPES]).not.toContain("json");
  });
});

describe("control choice per type", () => {
  test("switch, radio up to four options, select beyond, number, combobox, text, chips, json", () => {
    expect(controlFor({ type: "bool" })).toBe("switch");
    expect(controlFor({ type: "enum", values: ["a", "b", "c", "d"] })).toBe("radio");
    expect(controlFor({ type: "enum", values: ["a", "b", "c", "d", "e"] })).toBe("select");
    expect(controlFor({ type: "int", min: 1, max: 9 })).toBe("number");
    expect(controlFor({ type: "string", max: 9 }, { suggestions: ["opus"] })).toBe("combobox");
    expect(controlFor({ type: "string", max: 9 }, { suggestions: [] })).toBe("text");
    expect(controlFor({ type: "list" })).toBe("chips");
    expect(controlFor({ type: "json" })).toBe("json");
    expect(specFor("effortLevel")!.type).toBe("enum");
    expect(controlFor({ type: "enum", values: SETTING_SPECS["effortLevel"]!.options as string[] })).toBe("radio");
    expect(controlFor({ type: "enum", values: SETTING_SPECS["permissions.defaultMode"]!.options as string[] })).toBe("select");
    expect(specFor("enabledPlugins.a@b")!.type).toBe("boolean");
  });

  test("drafts: a list shows only its own file's entries; JSON round-trips and reports bad text", () => {
    const entries = [{ value: "A", source: "user" }, { value: "B", source: "local" }];
    expect(draftOf({ type: "list" }, entries, "local")).toEqual(["B"]);
    expect(valueOf({ type: "list" }, [])).toBeNull();
    expect(valueOf({ type: "json" }, draftOf({ type: "json" }, { a: [1] }))).toEqual({ a: [1] });
    expect(draftError({ type: "json" }, "{bad")).toContain("Not valid JSON");
    expect(draftError({ type: "int", min: 1, max: 9 }, "12")).toContain("1 to 9");
    expect(draftError({ type: "int", min: 1, max: 9 }, "4")).toBeNull();
  });
});

describe("agent callers", () => {
  const agent = { agent: true, id: "s-1", by: "manager:s-1" };
  const asAgent = (body: unknown, tag: string) => {
    const db = makeProject(ctx.home).db;
    const url = new URL(`${BASE}/api/claude/settings`);
    const req = new Request(url, { method: "PATCH", headers: { origin: BASE, "x-cm-token": TOKEN, "content-type": "application/json", "if-match": tag }, body: JSON.stringify(body) });
    markActor(req, agent.by, agent);
    return mod().write!(req, db, url.pathname, RW, PORT);
  };

  test("an agent is refused permissions, sandbox, plugins and free JSON keys; it may still set model; the owner may set all", async () => {
    const path = put(userPath(), {});
    for (const [key, value] of [["permissions.defaultMode", "bypassPermissions"], ["sandbox.enabled", false], ["enabledPlugins.x@y", true], ["custom.thing", 1], ["skipDangerousModePermissionPrompt", true]] as [string, unknown][]) {
      const res = await asAgent({ scope: "user", key, value }, etag(path));
      expect({ key, status: res.status }).toEqual({ key, status: 409 });
      expect(((await res.json()) as { error: string }).error).toContain("Only the owner");
    }
    expect(onDisk()).toEqual({});
    expect((await asAgent({ scope: "user", key: "model", value: "opus" }, etag(path))).status).toBe(200);
    expect(onDisk()).toEqual({ model: "opus" });
    expect((await patch({ scope: "user", key: "permissions.defaultMode", value: "acceptEdits" }, etag(path))).status).toBe(200);
    expect((await patch({ scope: "user", key: "custom.thing", value: 1 }, etag(path))).status).toBe(200);
  });
});

describe("server validation and reset", () => {
  test("an invalid enum, number, pattern or list is refused (400) and nothing is written", async () => {
    const path = put(userPath(), { model: "opus" });
    const before = readFileSync(path, "utf8");
    const bad: [string, unknown][] = [
      ["permissions.defaultMode", "yolo"], ["effortLevel", "max"], ["cleanupPeriodDays", 0], ["cleanupPeriodDays", 1.5], ["cleanupPeriodDays", "30"],
      ["theme", "neon"], ["sandbox.enabled", "yes"], ["permissions.allow", "Bash"], ["permissions.deny", [1]], ["enabledPlugins.a@b", "on"],
    ];
    for (const [key, value] of bad) {
      const res = await patch({ scope: "user", key, value }, etag(path));
      expect({ key, status: res.status }).toEqual({ key, status: 400 });
    }
    expect(readFileSync(path, "utf8")).toBe(before);
  });

  test("valid values write nested keys; null resets to default by removing the key and its empty parent", async () => {
    const path = put(userPath(), { model: "opus" });
    const set = async (key: string, value: unknown) => expect((await patch({ scope: "user", key, value }, etag(path))).status).toBe(200);
    await set("sandbox.enabled", true);
    await set("permissions.defaultMode", "acceptEdits");
    await set("permissions.allow", ["Bash(ls)"]);
    await set("theme", "custom:mine");
    await set("enabledPlugins.my.plugin@market", false);
    expect(onDisk()).toEqual({
      model: "opus", sandbox: { enabled: true }, permissions: { defaultMode: "acceptEdits", allow: ["Bash(ls)"] },
      theme: "custom:mine", enabledPlugins: { "my.plugin@market": false },
    });
    await set("sandbox.enabled", null);
    await set("permissions.allow", null);
    await set("permissions.defaultMode", null);
    await set("enabledPlugins.my.plugin@market", null);
    expect(onDisk()).toEqual({ model: "opus", theme: "custom:mine" });
  });

  test("unset rows carry a type, so every known key can be set from the page", async () => {
    put(userPath(), {});
    const view = (await (await get(mod(), makeProject(ctx.home).db, "/api/claude/settings")).json()) as SettingsView;
    const kinds = Object.fromEntries(view.effective.map((k) => [k.key, k.editable?.type]));
    expect(kinds).toMatchObject({ "sandbox.enabled": "bool", "permissions.defaultMode": "enum", theme: "string", "permissions.allow": "list", cleanupPeriodDays: "int" });
    expect(kinds["hooks"]).toBeUndefined();
    expect(kinds["apiKeyHelper"]).toBeUndefined();
  });

  test("an unknown key is edited as JSON; code-running, secret and proto keys, masked values and non-object parents are refused", async () => {
    const path = put(userPath(), { custom: 1 });
    const send = (key: string, value: unknown) => patch({ scope: "user", key, value }, etag(path));
    expect((await send("sandbox.network.allowedDomains", ["example.com"])).status).toBe(200);
    expect(onDisk().sandbox).toEqual({ network: { allowedDomains: ["example.com"] } });
    expect((await send("spinnerVerbs.verbs", ["Thinking"])).status).toBe(200);
    expect((await send("spinnerVerbs", { verbs: [] })).status).toBe(400); // a catalogued parent is edited leaf by leaf
    for (const key of ["hooks.PreToolUse", "statusLine.command", "apiKeyHelper", "extraKnownMarketplaces.x", "mcpServers.x", "my.tokenValue", "a.__proto__", "bad key"]) {
      expect({ key, status: (await send(key, "x")).status }).toEqual({ key, status: 400 });
    }
    expect((await send("spinnerVerbs.mode", "[masked]")).status).toBe(400);
    expect((await send("custom.deep", 1)).status).toBe(409); // custom is a number in the file; it is never overwritten
    expect(onDisk().custom).toBe(1);
    expect(existsSync(userPath())).toBe(true);
  });
});

describe("whyNotEditable", () => {
  test("every key the page refuses has a reason; editable keys have none", () => {
    expect(whyNotEditable("model")).toBeNull();
    expect(whyNotEditable("env.MY_VAR")).toBeNull();
    expect(whyNotEditable("autoUpdatesChannel")).toBeNull();
    expect(editableKind("autoUpdatesChannel")).toEqual({ type: "enum", values: ["latest", "stable"] });
    for (const key of ["hooks.PreToolUse", "statusLine.command", "apiKeyHelper", "extraKnownMarketplaces.x", "env.NODE_OPTIONS", "env.1BAD", "enabledPlugins.bad id", "my.tokenValue", "a.__proto__", "bad key", "sandbox", "enabledPlugins"]) {
      expect({ key, why: typeof whyNotEditable(key) }).toEqual({ key, why: "string" });
    }
    expect(whyNotEditable("env.NODE_OPTIONS")).toContain("NODE_OPTIONS");
    expect(whyNotEditable("hooks.PreToolUse")).toContain("Agents or Protection");
  });
});
