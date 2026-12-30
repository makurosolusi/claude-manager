import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { Timer } from "lucide-react";
import { renderToStaticMarkup as html } from "react-dom/server";
import { NotesFloat } from "../src/web/components/notes.float.tsx";
import { IconButton } from "../src/web/components/ui/icon.button.tsx";
import { KeyHint } from "../src/web/components/ui/key.hint.tsx";
import { WorkspaceComposer } from "../src/web/components/workspace.composer.tsx";
import { MoreEntry } from "../src/web/components/workspace.header.more.tsx";
import { EMPTY_META } from "../src/web/lib/workspace.meta.ts";
import { DEFAULTS, keyLabel, setOverrides, type ActionId } from "../src/web/lib/shortcuts.keys.ts";

const IDS = Object.keys(DEFAULTS) as ActionId[];
const real = Object.getOwnPropertyDescriptor(navigator, "platform");
const on = (platform: string) => Object.defineProperty(navigator, "platform", { configurable: true, value: platform });
beforeEach(() => on("MacIntel"));
afterEach(() => {
  setOverrides([]);
  if (real) Object.defineProperty(navigator, "platform", real);
  else delete (navigator as { platform?: string }).platform;
});

const button = () => html(<IconButton label="Schedule" keyId="jobs">x</IconButton>);
const entry = () => html(<MoreEntry id="jobs" icon={Timer} name="Schedule" keyId="jobs" onSelect={() => undefined} />);

describe("a control shows the key that works now", () => {
  test("on a Mac and on Windows", () => {
    expect(button()).toMatch(/<kbd[^>]*>⌥⇧J<\/kbd>/);
    expect(button()).toContain('aria-keyshortcuts="Alt+Shift+J"');
    expect(entry()).toMatch(/<kbd[^>]*>⌥⇧J<\/kbd>/);
    on("Win32");
    expect(button()).toMatch(/<kbd[^>]*>Alt\+Shift\+J<\/kbd>/);
    expect(entry()).toMatch(/<kbd[^>]*>Alt\+Shift\+J<\/kbd>/);
    expect(IDS.map((id) => keyLabel(id, false)).join(" ")).not.toMatch(/[⌘⌥⇧]/);
  });

  test("the Notes button follows the user's new key", () => {
    expect(html(<NotesFloat />)).toContain('aria-keyshortcuts="Alt+Shift+N"');
    setOverrides(["notes=Alt+Shift+KeyX"]);
    const after = html(<NotesFloat />);
    expect(after).toContain('aria-keyshortcuts="Alt+Shift+X"');
    expect(after).toMatch(/<kbd[^>]*>⌥⇧X<\/kbd>/);
  });

  test("a key taken by an earlier action leaves no cap and no empty attribute", () => {
    setOverrides(["jobs=Alt+Shift+KeyN"]); // Notes comes first and keeps it
    expect(html(<KeyHint id="jobs" />)).toBe("");
    expect(html(<KeyHint id={undefined} />)).toBe("");
    for (const out of [button(), entry()]) {
      expect(out).not.toContain("<kbd");
      expect(out).not.toContain("aria-keyshortcuts");
    }
  });

  test("a touch screen hides the cap, not the name", () => {
    for (const out of [button(), entry()]) {
      expect(out).toContain("Schedule");
      expect(out).toMatch(/<kbd[^>]*\[@media\(pointer:coarse\)\]:hidden/);
    }
  });
});

test("the Ask / Do it switch and the Upload entry show the key that works now", () => {
  setOverrides(["question=Alt+Shift+KeyX", "attach=Alt+Shift+KeyG"]);
  const out = html(<WorkspaceComposer allowQuestion onSend={() => undefined} working={false} onStop={() => undefined} onNewChat={() => undefined} meta={EMPTY_META} placeholder="Reply"
    attach={{ items: [], notice: null, uploading: false, failed: false } as never} />);
  expect(out).toMatch(/role="radiogroup"[^>]*aria-keyshortcuts="Alt\+Shift\+X"/);
  expect(out).toMatch(/aria-label="Upload files or images" aria-keyshortcuts="Alt\+Shift\+G"/);
  for (const key of ["⌥⇧X", "⌥⇧G"]) expect(out).toMatch(new RegExp(`<kbd[^>]*pointer:coarse[^>]*>${key}</kbd>`));
});

// Keys are written from the table (keyLabel, ariaKeys), never by hand. Comments are not read; the fixed keys are no action's key.
const WEB = join(import.meta.dir, "../src/web");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const written = (id: ActionId): string[] => {
  const win = keyLabel(id, false), mac = keyLabel(id, true);
  return [mac, win, win.replace("Ctrl+", "Ctrl "), win.replace("Ctrl+", "Meta+"), win.replace("Ctrl+", "Control+")];
};

const transpiler = { tsx: new Bun.Transpiler({ loader: "tsx" }), ts: new Bun.Transpiler({ loader: "ts" }) };
/** A source without its comments and types, JSX text as strings, and every escaped character written out. */
const codeOf = (path: string): string =>
  transpiler[path.endsWith(".tsx") ? "tsx" : "ts"].transformSync(readFileSync(path, "utf8"))
    .replace(/\\u\{?([0-9a-fA-F]{4})\}?|\\x([0-9a-fA-F]{2})/g, (_, u, x) => String.fromCharCode(parseInt(u ?? x, 16)))
    .replaceAll("\\\\", "\\");

test("no key of an action is written by hand in components, pages or lib", () => {
  const keys = [...new Set(IDS.flatMap(written))].map(escape).join("|");
  const byHand = new RegExp(`(?<![A-Za-z0-9+⌘⌥⇧])(${keys})(?![A-Za-z0-9])`);
  const found = ["components", "pages", "lib"].flatMap((dir) =>
    readdirSync(join(WEB, dir), { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f)).flatMap((f) => {
      const path = join(WEB, dir, f);
      return codeOf(path).split("\n").filter((line) => byHand.test(line)).map((line) => `${relative(WEB, path)}: ${line.trim()}`);
    }));
  expect(found).toEqual([]);
});
