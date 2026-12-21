import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ClaudeStatus } from "../src/host/claude.version.host.ts";
import { ConnectionBanners } from "../src/web/components/claude.connection.tsx";
import { VersionBody } from "../src/web/components/claude.version.card.tsx";
import { hostEnvText } from "../src/web/lib/claude.connection.ts";
import { SETTINGS_CATALOG, settingLabel } from "../src/web/lib/claude.settings.catalog.ts";
import { methodText, versionLine } from "../src/web/lib/claude.version.client.ts";

// test-only fixtures
const noop = () => {};
const status = (over: Partial<ClaudeStatus> = {}): ClaudeStatus =>
  ({ path: "/bin/claude", version: "2.1.345", method: null, installs: [], checkedAt: null, error: null, rule: null, floor: "2.0.0", ...over }) as unknown as ClaudeStatus;
const body = (s: ClaudeStatus, location?: unknown) =>
  renderToStaticMarkup(createElement(VersionBody, { view: { kind: "status", status: s }, busy: false, readOnly: false, error: null, onRecheck: noop, location: location as never }));

describe("version line", () => {
  test("an unknown installer is left out, never named", () => {
    expect(methodText("unknown")).toBeNull();
    expect(methodText(null)).toBeNull();
    expect(versionLine("2.1.345", "unknown")).toBe("2.1.345");
    expect(versionLine("2.1.345", "brew")).toBe("2.1.345 · Homebrew");
    expect(body(status({ method: null }))).not.toContain("unknown installer");
    expect(body(status({ method: "unknown" as never }))).not.toContain("installer");
    expect(body(status({ method: "brew" }))).toContain("Homebrew");
  });
  test("the 'Where it is installed' fold is absent without content and present with a location", () => {
    expect(body(status())).not.toContain("Where it is installed");
    expect(body(status(), createElement("p", null, "here"))).toContain("Where it is installed");
  });
});

describe("host login banner", () => {
  const f = { name: "ANTHROPIC_AUTH_TOKEN", fp: "…QUfz·4f070dc1", baseUrlHost: "p.example.test" };
  test("plain words, no variable name in the sentence, no token tail or fingerprint anywhere", () => {
    expect(hostEnvText(f)).not.toMatch(/ANTHROPIC|QUfz|4f070dc1/);
    const out = renderToStaticMarkup(createElement(ConnectionBanners, { view: { entries: [], settingsEnv: [], allUnusable: false } as never, canWrite: true, busy: false, onMove: noop, hostEnv: [f] }));
    expect(out).toContain("signed in with a sign-in key");
    expect(out).not.toMatch(/QUfz|4f070dc1/);
    expect(out).toContain("<details");
    expect(out).not.toContain("<details open");
  });
});

describe("More settings labels", () => {
  test("technical words become plain words, the file name stays only as a hint", () => {
    for (const k of ["sandbox", "sandbox.enabled", "sandbox.autoAllowBashIfSandboxed", "sandbox.excludedCommands", "respectGitignore", "enableAllProjectMcpServers", "enabledMcpjsonServers", "disabledMcpjsonServers"]) {
      expect({ k, label: settingLabel(k) }).toEqual({ k, label: expect.not.stringMatching(/sandbox|gitignore|mcp/i) });
      expect(SETTINGS_CATALOG[k]!.label).not.toMatch(/sandbox|gitignore|mcp/i);
    }
    expect(SETTINGS_CATALOG.respectGitignore!.description).toContain(".gitignore");
  });
});
