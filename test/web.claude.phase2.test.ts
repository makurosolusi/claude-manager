import { describe, expect, test } from "bun:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { EffectiveKey, MdEntry, PluginsView, SettingsView } from "../src/server/claude.types.ts";
import { ADD_ENV, EnvAdd, EnvValueForm, REDIRECT_WARNING, SET_NEW_VALUE } from "../src/web/components/claude.env.tsx";
import { NewMdForm } from "../src/web/components/claude.md.new.tsx";
import { SettingsGroups as SettingsTable, VALUE_HIDDEN } from "../src/web/components/claude.settings.group.tsx";

// Claude page phase 2 controls (PLAN/18 §9, §10). Split from web.claude.test.ts, which is at its size limit.

const html = (el: ReactElement) => renderToStaticMarkup(el);
const count = (s: string, needle: string) => s.split(needle).length - 1;
const noop = () => {};

describe("env rows", () => {
  const envRow = { key: "env.MY_VAR", value: "[masked]", source: "user", overridden: [], editable: { type: "env" }, lockedBy: null } satisfies EffectiveKey;
  const view: SettingsView = { project: null, warnings: [], sources: [], effective: [envRow] };
  const envTable = (readOnly: boolean) => html(createElement(SettingsTable, { view, readOnly, pending: null, onSave: noop }));

  test("show the name and value hidden, Edit and Remove, and no input until asked; read-only hides both", () => {
    const out = envTable(false);
    expect(out).toContain("MY_VAR");
    expect(out).toContain(VALUE_HIDDEN);
    expect(out).not.toContain("[masked]");
    expect(out).toContain('aria-label="Edit env.MY_VAR"');
    expect(out).toContain(">Remove variable<");
    expect(out).not.toContain("<input");
    const ro = envTable(true);
    expect(ro).toContain(VALUE_HIDDEN);
    expect(ro).not.toContain("<button");
  });

  test("the value input is a password field, never prefilled; a redirecting name shows the warning", () => {
    const out = html(createElement(EnvValueForm, { name: "MY_VAR", busy: false, onSave: noop }));
    expect(out).toMatch(/<input[^>]*type="password"[^>]*value=""/);
    expect(out).toContain('autoComplete="new-password"');
    expect(out).not.toContain(REDIRECT_WARNING);
    expect(html(createElement(EnvValueForm, { name: "ANTHROPIC_BASE_URL", busy: false, onSave: noop }))).toContain(REDIRECT_WARNING);
    expect(html(createElement(EnvAdd, { hasProject: false, busy: false, onSave: noop }))).toContain(ADD_ENV);
  });
});

describe("skill and command edits", () => {
  test("New skill and New command buttons", () => {
    expect(html(createElement(NewMdForm, { kind: "skill", hasProject: true, busy: false, onCreate: noop }))).toContain("New skill");
    expect(html(createElement(NewMdForm, { kind: "command", hasProject: false, busy: false, onCreate: noop }))).toContain("New command");
  });
});
