import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { EffectiveKey, SettingsView } from "../src/server/claude.types.ts";
import { CONNECTIONS_DOWN, ConnectionsDown } from "../src/web/components/claude.connection.tsx";
import { ownerNote } from "../src/web/components/claude.hooks.group.tsx";
import { SettingsGroups } from "../src/web/components/claude.settings.group.tsx";
import { StatusLineBody } from "../src/web/components/claude.statusline.tsx";

// test-only fixtures
const noop = () => {};
const edit = { type: "string", max: 100 } as const;
const key = (k: string, value: unknown, over: Partial<EffectiveKey> = {}): EffectiveKey => ({ key: k, value, source: "user", overridden: [], editable: edit, lockedBy: null, ...over });
const unset = (k: string, over: Partial<EffectiveKey> = {}) => key(k, undefined, { source: null, ...over });
const view = (effective: EffectiveKey[]): SettingsView => ({ project: null, warnings: [], sources: [], effective });
const html = (v: SettingsView, searching = false) => renderToStaticMarkup(createElement(SettingsGroups, { view: v, readOnly: false, pending: null, onSave: noop, searching }));
/** The main view (before the "More settings" fold) and the fold itself. */
const split = (out: string) => { const i = out.indexOf("More settings ("); return [i < 0 ? out : out.slice(0, i), i < 0 ? "" : out.slice(i)] as const; };
/** The opening tag of the details element that holds the "More settings" title. */
const foldTag = (out: string) => {
  const head = out.slice(0, out.indexOf("More settings ("));
  return head.slice(head.lastIndexOf("<details")).split(">")[0]!;
};

const sample = view([
  key("theme", "dark"),
  unset("model"), unset("language"), unset("effortLevel"),
  unset("outputStyle"), unset("fallbackModel", { editable: { type: "list" } as never }), unset("permissions.allow", { editable: { type: "list" } as never }),
  unset("alwaysThinkingEnabled", { editable: { type: "bool" } }),
  unset("includeCoAuthoredBy", { editable: { type: "bool" } }),
]);

describe("unset rows fold into More settings", () => {
  test("set rows and the common few stay; every other unset row is in one closed fold with a count", () => {
    const [main, fold] = split(html(sample));
    for (const shown of [">Theme<", ">Model<", ">Response language<", ">Effort level<"]) expect(main).toContain(shown);
    for (const folded of ["Output style", "Fallback model", "Allowed tools", "Extended thinking"]) {
      expect({ folded, inMain: main.includes(folded), inFold: fold.includes(folded) }).toEqual({ folded, inMain: false, inFold: true });
    }
    expect(fold.startsWith("More settings (4)")).toBe(true);
    expect(foldTag(html(sample))).not.toContain("open"); // closed
  });

  test("a search opens the fold so matches are visible", () => {
    expect(foldTag(html(sample, true))).toContain("open");
  });

  test("no unset rows means no fold", () => {
    expect(html(view([key("theme", "dark")]))).not.toContain("More settings");
  });
});

describe("wording matches the state", () => {
  test("a set theme shows only its value, not the default beside it", () => {
    const out = html(view([key("theme", "dark")]));
    expect(out).toContain(">Dark<");
    expect(out).not.toContain("Follows your system");
  });

  test("an unset theme names its default", () => {
    expect(html(view([unset("theme")]))).toContain("Follows your system (default)");
  });

  test("an unset Extended thinking never says it stays on beside an Off switch", () => {
    const [, fold] = split(html(sample));
    expect(fold).toContain("Not turned on");
    expect(fold).not.toContain("stays on");
    expect(fold).toContain(">Off<");
  });

  test("a deprecated key is hidden when unset and a plain note without a switch when set", () => {
    expect(html(sample)).not.toContain("Co-authored-by");
    const out = html(view([key("includeCoAuthoredBy", false, { editable: { type: "bool" } })]));
    expect(out).toContain("Co-authored-by line");
    expect(out).toContain("Deprecated: replaced by Commit attribution");
    expect(out).not.toContain('role="switch"');
  });
});

describe("plain messages", () => {
  test("the connections card says the service is down in one line, with no status, path or error code", () => {
    const out = renderToStaticMarkup(createElement(ConnectionsDown, { onRetry: noop }));
    expect(out.replaceAll("&#x27;", "'")).toContain(CONNECTIONS_DOWN);
    expect(CONNECTIONS_DOWN).toBe("Can't read connections right now; the background service isn't running.");
    expect(out).not.toMatch(/503|ENOENT|\/api\//);
  });

  test("the status line card puts the command in a code chip and does not start with it", () => {
    const body = renderToStaticMarkup(createElement(StatusLineBody, {
      view: { installed: false, mode: "off", state: "none", notes: [], preview: { standard: [], minimal: [] }, etag: "e" } as never, readOnly: false, busy: false, onPick: noop,
    }));
    expect(body).toContain("<code");
    expect(body).toContain(">claude-manager install</code>");
    expect(body).not.toContain("Needs the installed binary");
    expect(body.replace(/<[^>]+>/g, "")).not.toMatch(/^claude-manager /);
  });

  test("a hook group named after a program explains itself; plugin and own groups need no note", () => {
    expect(ownerNote("From jcode")).toContain("jcode");
    expect(ownerNote("From the foo plugin")).toBeNull();
    expect(ownerNote("Your own hooks")).toBeNull();
  });
});
