import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { changesProtection } from "../src/policy/policy.three.ts";
import { BUILTINS, builtinDef, MODE_TEXT, nameProblem, previewLines } from "../src/policy/preset.builtin.ts";
import type { PolicyResponse } from "../src/server/policy.types.ts";
import type { PresetsResponse, PresetView } from "../src/server/presets.types.ts";
import { PresetEditor } from "../src/web/components/preset.editor.tsx";
import { freeName, PresetSection } from "../src/web/components/preset.section.tsx";
import { create, duplicate, edit, pick, remove } from "../src/web/lib/presets.use.ts";

const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el).replaceAll("&#x27;", "'");
const view = (id: string, over: Partial<PresetView> = {}): PresetView => {
  const b = BUILTINS.find((x) => x.id === id) ?? { id, name: "Mine", mode: "plan" as const, bestFor: "Your own preset." };
  const t = MODE_TEXT[b.mode];
  return { id: b.id, name: b.name, ...builtinDef(b), ready: id !== "c-1", bestFor: b.bestFor, itself: t.itself, asks: t.asks, never: t.never, disabled: null, ...over };
};
const data = (over: Partial<PresetsResponse> = {}): PresetsResponse => ({
  presets: [...BUILTINS.map((b) => view(b.id)), view("c-1", { notes: "for reviews" })], active: "auto", current: { mode: null, label: "Claude Code's default", overrides: {} },
  notes: [], blocked: {}, projects: [], can_apply: true, why: null, can_undo: false, etag: "e", ...over,
});
const policy = { protect: "off", config: null, rows: [], can_apply: true, sleep: null, etag: "e" } as PolicyResponse;
const section = (over: Partial<PresetsResponse> = {}, writable = true, from: Partial<PolicyResponse> = {}) =>
  html(createElement(PresetSection, { data: data(over), policy: { ...policy, ...from }, writable, busy: false, error: null, onChange: async () => true }));

describe("preset cards", () => {
  test("a radio group with one tab stop, the active one marked in text, 44 px", () => {
    const out = section();
    expect(out).toContain('role="radiogroup"');
    expect(out.match(/role="radio"/g)).toHaveLength(6);
    expect(out.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(out.match(/tabindex="0"/g)).toHaveLength(1);
    expect(out.match(/<\/svg>Active</g)).toHaveLength(1);
    expect(out.match(/<button type="button" role="radio"[^>]*class="flex min-h-11/g)).toHaveLength(6);
    for (const b of BUILTINS) for (const s of [b.name, b.bestFor]) expect(out).toContain(s);
    // Only the picked choice spells out what it does; each of the others has a Details button for it.
    expect(out.match(/By itself:/g)).toHaveLength(1);
    expect(out.match(/aria-label="Details of /g)).toHaveLength(5);
    expect(out).toContain("Claude does the work after a safety check and asks you rarely.");
    expect(out).toContain("sessions you start from now on, in all projects. Running sessions keep theirs: change one with Shift+Tab");
    expect(out).toContain("for reviews");
  });
  test("only own presets can be edited and deleted; every one can be duplicated", () => {
    const out = section();
    expect(out.match(/>Edit</g)).toHaveLength(1);
    expect(out.match(/>Delete</g)).toHaveLength(1);
    expect(out.match(/>Duplicate</g)).toHaveLength(6);
  });
  test("the owner's own settings, notes, a forbidden card and a project's mode are said in words", () => {
    const out = section({ active: null, notes: ["Auto isn't available here: x."], presets: [view("skip", { disabled: "Turned off by your organization." })], projects: [{ name: "shop", path: "~/shop/.claude/settings.json", effect: "Sessions there start in Plan." }] });
    for (const s of ["Your settings", "They stay until you pick a preset", "Auto isn't available here", "Not available: Turned off by your organization.", 'aria-disabled="true"', "~/shop/.claude/settings.json", "Sessions there start in Plan."]) expect(out).toContain(s);
  });
  test("the default, skip permissions, comes first and stays marked, whatever order they were made in", () => {
    const out = section({ presets: [view("auto"), view("skip")] });
    expect(out.indexOf('data-preset="skip"')).toBeLessThan(out.indexOf('data-preset="auto"'));
    expect(out).toMatch(/text-tone-danger-fg">Dangerously skip permissions</);
  });
  test("read-only and a source run offer no change, and neither shows a command", () => {
    const source = section({ can_apply: false, why: "Needs the installed binary" }, true, { can_apply: false });
    for (const out of [section({}, false), source]) {
      expect(out).not.toMatch(/>(?:Edit|Delete|Duplicate|Create your own preset)</);
      expect(out.match(/aria-disabled="true"/g)).toHaveLength(6);
    }
    expect(source).not.toContain("installed binary");
    expect(source).not.toContain("claude-manager dashboard");
  });
  test("an installed binary names the true reason: one project only, or not set up", () => {
    const blocked = { can_apply: false, why: "server words" };
    const oneProject = section(blocked, true, { config: { scope: "project" } as PolicyResponse["config"] });
    expect(oneProject).toContain("installed in one project only");
    expect(oneProject).toContain("Show the set-up command");
    const notSetUp = section({ can_apply: false, why: "server words" });
    expect(notSetUp).toContain("claude-manager is not set up yet");
    expect(notSetUp).toMatch(/aria-expanded="false"[^>]*>Show the set-up command</);
    expect(notSetUp).not.toContain("Run claude-manager install");
  });
  test("freeName never collides and stays short", () => {
    expect(freeName("Plan copy", [])).toBe("Plan copy");
    expect(freeName("Plan copy", ["plan copy", "Plan copy 2"])).toBe("Plan copy 3");
    const long = freeName("x".repeat(60), ["x".repeat(40)]);
    expect([long.length, nameProblem(long, ["x".repeat(40)])]).toEqual([40, null]);
  });
});

describe("editor", () => {
  const editor = (over: Record<string, unknown> = {}) => html(createElement(PresetEditor, {
    title: "Edit preset", saveLabel: "Save preset", start: { name: "Mine", mode: "plan", overrides: { coder: { push: "deny" } }, notes: "n" }, others: [], blocked: { bypassPermissions: "Turned off." },
    policy, busy: false, error: null, activates: true, onSave: () => {}, onCancel: () => {}, ...over,
  } as Parameters<typeof PresetEditor>[0]));
  test("every field has a label, and the preview says it in plain words", () => {
    const out = editor();
    for (const s of ["Name", "Claude Code mode", "Notes (optional)", "Set by hand", "What this does", "By itself: ", "1 choice set by hand."]) expect(out).toContain(s);
    expect(out).not.toContain("Protection");
    expect(out).toContain('<option value="bypassPermissions" disabled="">');
    expect(editor({ error: "Could not save" })).toContain('role="alert"');
  });
  test("preview lines follow the preset", () => {
    expect(previewLines({ mode: "dontAsk", overrides: {} })).toEqual(["By itself: Read files in your project and use tools you allowed beforehand.", "Asks: Nothing.", "Never: Anything you did not allow beforehand; it is denied."]);
    expect(previewLines({ mode: "plan", overrides: { coder: { push: "deny", web: "ask" } } }).at(-1)).toBe("2 choices set by hand.");
  });
});

test("the requests: only skip permissions sends a confirmation, and ids are encoded", () => {
  const draft = { name: " A ", mode: "plan" as const, overrides: {}, notes: "" };
  expect(pick("a b", "A", false)).toEqual({ method: "PUT", path: "/api/policy/presets/a%20b/use", body: {}, text: "Done · Preset: A" });
  expect(pick("skip", "S", true).body).toEqual({ confirm: true });
  expect(create(draft, false).body).toEqual({ ...draft, use: true });
  expect(duplicate("plan", draft).body).toEqual({ ...draft, from: "plan" });
  expect(edit("c-1", draft, true)).toMatchObject({ method: "PATCH", path: "/api/policy/presets/c-1", body: { confirm: true } });
  expect(remove("c-1", "A", true).text).toBe("Done · Deleted A; Auto is used now");
});

test("with protection on, a preset change counts as changing the protection; reading one does not", () => {
  const changes = (s: string) => changesProtection({ argv: s.split(" "), ins: [], outs: [] } as unknown as Parameters<typeof changesProtection>[0], false, "/w");
  for (const s of ["claude-manager preset use skip --confirm true", "claude-manager preset edit x --mode plan", "claude-manager app change preset.undo", "curl -X PUT http://127.0.0.1:5757/api/policy/presets/auto/use"]) expect([s, changes(s)]).toEqual([s, true]);
  for (const s of ["claude-manager preset list", "claude-manager preset show plan", "claude-manager preset use plan --dry-run", "claude-manager app read preset.list"]) expect([s, changes(s)]).toEqual([s, false]);
});
