import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  addHookGroup, type ExtraHook, type HookGroup, hookPrunePaths, pruneEmpty, removeHookGroup,
} from "../src/install/settings.hooks.ts";
import { applyPolicySettings, type PolicyDesired, revertPolicySettings } from "../src/install/settings.lists.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const settingsFile = () => join(ctx.claude, "settings.json");
const read = () => readFileSync(settingsFile(), "utf8");
const readJson = () => JSON.parse(read());

// test-only fixtures
const cmd = (arg: string): HookGroup["hooks"] => [{ type: "command", command: "/opt/cm/claude-manager", args: ["hook", arg], timeout: 5 }];
const MAIN: HookGroup = { matcher: "Bash|Edit", hooks: cmd("pre-tool-use") };
const EXTRAS: ExtraHook[] = [
  { event: "Stop", group: { hooks: cmd("stop") } },
  { event: "SessionStart", group: { matcher: "startup", hooks: cmd("session-start") } },
  { event: "UserPromptSubmit", group: { hooks: cmd("prompt") } },
  { event: "PreToolUse", group: { matcher: "Bash", hooks: cmd("sleep-guard") } },
];
const DENY_KEY = "permissions.denyInsteadOfPrompting";
const DESIRED: PolicyDesired = {
  entries: [{ list: "permissions.deny", value: "Read(**/.env)" }],
  hook: MAIN,
  extraHooks: EXTRAS,
  keys: { [DENY_KEY]: true },
};

function seed(text: string) {
  mkdirSync(ctx.claude, { recursive: true });
  writeFileSync(settingsFile(), text);
}

describe("hook helpers per event (pure)", () => {
  test("PreToolUse stays the default event; other events get their own list", () => {
    const s: Record<string, unknown> = {};
    expect(addHookGroup(s, MAIN)).toBe(true);
    expect(addHookGroup(s, EXTRAS[0]!.group, "Stop")).toBe(true);
    expect(addHookGroup(s, EXTRAS[0]!.group, "Stop")).toBe(false);
    expect(s).toEqual({ hooks: { PreToolUse: [MAIN], Stop: [EXTRAS[0]!.group] } });
    expect(removeHookGroup(s, EXTRAS[0]!.group)).toBe("missing");
    expect(removeHookGroup(s, EXTRAS[0]!.group, "Stop")).toBe("removed");
    pruneEmpty(s, hookPrunePaths(["Stop"]));
    expect(s).toEqual({ hooks: { PreToolUse: [MAIN] } });
    expect(removeHookGroup(s, MAIN)).toBe("removed");
    pruneEmpty(s, hookPrunePaths([]));
    expect(s).toEqual({});
  });
});

describe("apply / revert extra hooks and nested keys", () => {
  const roundTrip = async () => {
    const { record } = await applyPolicySettings(settingsFile(), DESIRED);
    const hooks = readJson().hooks;
    expect(hooks.PreToolUse).toEqual([MAIN, EXTRAS[3]!.group]);
    for (const x of EXTRAS.slice(0, 3)) expect(hooks[x.event].at(-1)).toEqual(x.group);
    expect(readJson().permissions.denyInsteadOfPrompting).toBe(true);
    expect(record.extraHooks).toEqual(EXTRAS);
    const res = await revertPolicySettings(record);
    expect(res.extraHooks.map((x) => x.result)).toEqual(["removed", "removed", "removed", "removed"]);
    return res;
  };

  test("byte-identical round trip with a pre-existing file", async () => {
    const original = '{ "theme":"dark",\n\t"hooks":{"Stop":[{"hooks":[{"type":"command","command":"mine"}]}]},  "zeta": 1 }';
    seed(original);
    const res = await roundTrip();
    expect(res.ops).toEqual([{ path: settingsFile(), op: "restore" }]);
    expect(read()).toBe(original);
  });

  test("round trip without a pre-existing file removes it", async () => {
    const res = await roundTrip();
    expect(res.ops).toEqual([{ path: settingsFile(), op: "remove" }]);
    expect(existsSync(settingsFile())).toBe(false);
  });

  test("a user's own denyInsteadOfPrompting: true is restored as-is", async () => {
    const original = '{"permissions": {"denyInsteadOfPrompting": true}}';
    seed(original);
    const { record } = await applyPolicySettings(settingsFile(), DESIRED);
    expect(record.keys[DENY_KEY]).toEqual({ prev: true, written: true });
    // A later user edit defeats the backup compare, so the key itself must come back via `prev`.
    writeFileSync(settingsFile(), JSON.stringify({ ...readJson(), theme: "light" }));
    await revertPolicySettings(record);
    expect(readJson()).toEqual({ permissions: { denyInsteadOfPrompting: true }, theme: "light" });
    // Through the manifest (JSON round trip) the record stays valid.
    seed(original);
    const again = await applyPolicySettings(settingsFile(), DESIRED);
    await revertPolicySettings(JSON.parse(JSON.stringify(again.record)));
    expect(read()).toBe(original);
  });

  test("a hand-edited Stop group is kept and reported", async () => {
    const { record } = await applyPolicySettings(settingsFile(), DESIRED);
    const s = readJson();
    s.hooks.Stop[0].hooks[0].timeout = 60;
    writeFileSync(settingsFile(), JSON.stringify(s));
    const res = await revertPolicySettings(record);
    expect(res.extraHooks).toContainEqual({ event: "Stop", result: "keep-modified" });
    expect(res.hook).toBe("removed");
    expect(res.ops).toContainEqual({ path: settingsFile(), op: "keep-modified" });
    expect(readJson()).toEqual({ hooks: { Stop: [{ hooks: [{ ...cmd("stop")[0]!, timeout: 60 }] }] } });
  });

  test("re-apply does not duplicate groups, and re-adds a missing extra group", async () => {
    const first = await applyPolicySettings(settingsFile(), DESIRED);
    const second = await applyPolicySettings(settingsFile(), DESIRED, first.record);
    expect(second.changed).toBe(false);
    expect(second.record).toEqual(first.record);
    expect(readJson().hooks.PreToolUse).toHaveLength(2);
    const s = readJson();
    delete s.hooks.UserPromptSubmit;
    writeFileSync(settingsFile(), JSON.stringify(s));
    const third = await applyPolicySettings(settingsFile(), DESIRED, second.record);
    expect(third.changes).toContainEqual({ op: "add", list: "hooks.UserPromptSubmit", value: EXTRAS[2]!.group });
    expect(readJson().hooks.UserPromptSubmit).toEqual([EXTRAS[2]!.group]);
    expect(third.record.extraHooks).toEqual(EXTRAS);
  });

  test("dropping the extras leaves the main group intact", async () => {
    const first = await applyPolicySettings(settingsFile(), DESIRED);
    const second = await applyPolicySettings(settingsFile(), { ...DESIRED, extraHooks: [] }, first.record);
    expect(second.record.extraHooks).toBeUndefined();
    expect(second.record.hook).toEqual({ group: MAIN });
    expect(readJson().hooks).toEqual({ PreToolUse: [MAIN] });
    expect(second.changes.filter((c) => c.op === "remove")).toHaveLength(4);
  });

  test("an extra group the user already had is not ours and survives revert", async () => {
    seed(JSON.stringify({ hooks: { Stop: [EXTRAS[0]!.group] } }));
    const { record } = await applyPolicySettings(settingsFile(), DESIRED);
    expect(record.extraHooks?.map((x) => x.event)).toEqual(["SessionStart", "UserPromptSubmit", "PreToolUse"]);
    writeFileSync(settingsFile(), JSON.stringify({ ...readJson(), theme: "x" }));
    await revertPolicySettings(record);
    expect(readJson()).toEqual({ hooks: { Stop: [EXTRAS[0]!.group] }, theme: "x" });
  });
});
