import { describe, expect, test } from "bun:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { EffectiveKey, MdEntry, PluginsView, SettingsView } from "../src/server/claude.types.ts";
import { ADD_ENV, EnvAdd, EnvValueForm, REDIRECT_WARNING, SET_NEW_VALUE } from "../src/web/components/claude.env.tsx";
import { MarketplaceList, UPDATE_MARKETPLACE } from "../src/web/components/claude.marketplaces.tsx";
import { NewMdForm } from "../src/web/components/claude.md.new.tsx";
import { PluginsPanel } from "../src/web/components/claude.plugins.tsx";
import { SettingsTable } from "../src/web/components/claude.settings.tsx";
import { MdRows } from "../src/web/components/claude.skills.tsx";

// Claude page phase 2 controls (PLAN/18 §9, §10). Split from web.claude.test.ts, which is at its size limit.

const html = (el: ReactElement) => renderToStaticMarkup(el);
const count = (s: string, needle: string) => s.split(needle).length - 1;
const noop = () => {};

describe("env rows", () => {
  const envRow = { key: "env.MY_VAR", value: "[masked]", source: "user", overridden: [], editable: { type: "env" }, lockedBy: null } satisfies EffectiveKey;
  const view: SettingsView = { project: null, warnings: [], sources: [], effective: [envRow] };
  const envTable = (readOnly: boolean) => html(createElement(SettingsTable, { view, readOnly, pending: null, onSave: noop }));

  test("show the masked value, Set new value… and Remove, and no input until asked; read-only hides both", () => {
    const out = envTable(false);
    expect(out).toContain("[masked]");
    expect(out).toContain(SET_NEW_VALUE);
    expect(out).toContain(">Remove variable<");
    expect(out).not.toContain("<input");
    const ro = envTable(true);
    expect(ro).not.toContain(SET_NEW_VALUE);
    expect(ro).not.toContain("<button");
  });

  test("the value input is a password field, never prefilled; a redirecting name shows the warning", () => {
    const out = html(createElement(EnvValueForm, { name: "MY_VAR", busy: false, onSave: noop }));
    expect(out).toMatch(/<input[^>]*type="password"[^>]*value=""/);
    expect(out).toContain('autoComplete="new-password"');
    expect(out).not.toContain(REDIRECT_WARNING);
    expect(html(createElement(EnvValueForm, { name: "ANTHROPIC_BASE_URL", busy: false, onSave: noop }))).toContain(REDIRECT_WARNING);
    expect(html(createElement(EnvAdd, { busy: false, onSave: noop }))).toContain(ADD_ENV);
  });
});

describe("plugin and marketplace update", () => {
  test("installed plugins get Update; each known marketplace gets Update marketplace; read-only hides them", () => {
    const view = { cli: "ok", marketplaces: [{ name: "mkt", source: {} }], cachedAt: null, available: [],
      installed: [{ id: "a@mkt", version: "1", scope: "user", enabled: true, errors: [], notes: [], mcp: [], projectPath: null }] } satisfies PluginsView;
    const out = html(createElement(PluginsPanel, { view, readOnly: false, pending: null, onAction: noop, onAskUninstall: noop }));
    expect(out).toContain(">Update<");
    expect(out).toContain(UPDATE_MARKETPLACE);
    const ro = html(createElement(PluginsPanel, { view, readOnly: true, pending: null, onAction: noop, onAskUninstall: noop }));
    expect(ro).not.toContain(">Update<");
    expect(ro).not.toContain(UPDATE_MARKETPLACE);
    expect(html(createElement(MarketplaceList, { marketplaces: view.marketplaces, readOnly: false, locked: false, pending: "marketplace:mkt", onUpdate: noop }))).toContain("Updating…");
  });
});

describe("skill and command edits", () => {
  test("editable rows say Edit; others and read-only say View; New skill and New command buttons", () => {
    const row = (name: string, editable: boolean): MdEntry => ({ id: name, kind: "skill", name, scope: "user", path_display: `~/${name}`, bytes: 1, lines: 1, description: null, flags: [], editable });
    const rows = (readOnly: boolean) => html(createElement("table", null, createElement("tbody", null, createElement(MdRows, { entries: [row("a", true), row("b", false)], selected: null, readOnly, onView: noop }))));
    expect(count(rows(false), ">Edit<")).toBe(1);
    expect(count(rows(false), ">View<")).toBe(1);
    expect(count(rows(true), ">Edit<")).toBe(0);
    expect(html(createElement(NewMdForm, { kind: "skill", hasProject: true, busy: false, onCreate: noop }))).toContain("New skill");
    expect(html(createElement(NewMdForm, { kind: "command", hasProject: false, busy: false, onCreate: noop }))).toContain("New command");
  });
});
