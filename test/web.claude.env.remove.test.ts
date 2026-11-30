import { describe, expect, test } from "bun:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ClaudeScope, EffectiveKey, SettingsSource, SettingsView } from "../src/server/claude.types.ts";
import { EnvControl, needsConfirm, removeTarget, removeTitle } from "../src/web/components/claude.env.tsx";
import { SettingsGroups as SettingsTable } from "../src/web/components/claude.settings.group.tsx";

// Env Remove writes to the file that holds the value, not to "Save to".

const html = (el: ReactElement) => renderToStaticMarkup(el);
const noop = () => {};
const src = (scope: ClaudeScope, path: string, readOnly = false): SettingsSource => ({ scope, path, exists: true, etag: "e", error: null, readOnly, raw: {} });
const row = (source: ClaudeScope | null, lockedBy: EffectiveKey["lockedBy"] = null): EffectiveKey =>
  ({ key: "env.FOO", value: "[masked]", source, overridden: [], editable: { type: "env" }, lockedBy });
const view = (sources: SettingsSource[], k: EffectiveKey): SettingsView => ({ project: "/p", warnings: [], sources, effective: [k] });

describe("env Remove target", () => {
  test("is the source scope's file, with its path in the confirm title", () => {
    const k = row("local");
    const t = removeTarget(view([src("user", "/h/.claude/settings.json"), src("local", "/p/.claude/settings.local.json")], k), k);
    expect(t).toEqual({ scope: "local", label: "Local settings", path: "/p/.claude/settings.local.json" });
    expect(removeTitle("FOO", t as Extract<typeof t, { scope: "local" }>)).toBe("Remove FOO from Local settings (/p/.claude/settings.local.json)?");
  });

  test("skips a read-only legacy file of the same scope", () => {
    const k = row("user");
    const t = removeTarget(view([src("user", "/h/legacy.json", true), src("user", "/h/.claude/settings.json")], k), k);
    expect(t).toMatchObject({ scope: "user", path: "/h/.claude/settings.json" });
  });

  test("managed, claude-manager-owned, read-only-only and unset have a reason and no scope", () => {
    for (const [k, sources, reason] of [
      [row("managed"), [src("managed", "/m.json", true)], "managed"],
      [row("user", "managed"), [src("user", "/u.json")], "managed"],
      [row("user", "claude-manager"), [src("user", "/u.json")], "claude-manager"],
      [row("user"), [src("user", "/u.json", true)], "read-only"],
      [row(null), [], "not set"],
    ] as const) {
      const t = removeTarget(view([...sources], k), k);
      expect(t).toHaveProperty("reason");
      expect((t as { reason: string }).reason).toContain(reason);
    }
  });

  test("a row with a reason shows it and no Remove button; a writable row shows Remove", () => {
    const blocked = html(createElement(EnvControl, { name: "FOO", target: { reason: "set by managed settings; it can't be removed here" }, busy: false, onSave: noop }));
    expect(blocked).not.toContain(">Remove variable<");
    expect(blocked).toContain("set by managed settings");
    const k = row("project");
    const table = html(createElement(SettingsTable, { view: view([src("project", "/p/.claude/settings.json")], k), readOnly: false, pending: null, onSave: noop }));
    expect(table).toContain(">Remove variable<");
  });
});

describe("env confirm names (client mirrors the server rule)", () => {
  test("endpoints, CA and telemetry confirm; NO_PROXY does not; case-insensitive", () => {
    for (const n of ["OTEL_EXPORTER_OTLP_ENDPOINT", "otel_exporter_otlp_endpoint", "NODE_EXTRA_CA_CERTS", "ssl_cert_dir", "CLAUDE_CODE_ENABLE_TELEMETRY", "OTEL_LOG_USER_PROMPTS", "HTTPS_PROXY", "ANTHROPIC_BASE_URL"]) {
      expect({ n, c: needsConfirm(n) }).toEqual({ n, c: true });
    }
    for (const n of ["NO_PROXY", "no_proxy", "EDITOR", "MY_VAR"]) expect({ n, c: needsConfirm(n) }).toEqual({ n, c: false });
  });
  test("provider switches, custom headers and other CA bundles confirm", () => {
    const names = ["CLAUDE_CODE_USE_BEDROCK", "claude_code_use_vertex", "ANTHROPIC_CUSTOM_HEADERS", "OTEL_EXPORTER_OTLP_HEADERS", "REQUESTS_CA_BUNDLE", "CURL_CA_BUNDLE"];
    for (const n of names) expect({ n, c: needsConfirm(n) }).toEqual({ n, c: true });
  });
});
