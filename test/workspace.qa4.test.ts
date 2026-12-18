import { describe, expect, test } from "bun:test";
import { CLIENT_SOURCE } from "../src/server/workspace.preview.client.ts";
import { suggest } from "../src/web/lib/workspace.suggest.ts";
import type { ShellInfo } from "../src/web/lib/workspace.shells.ts";

// Browser QA of Workspace phase 2 (Preview tab, suggestions, toasts). The first test was found failing and is fixed since bbf980c (kept as a regression pin); the others fail today on purpose.

describe("QA: the Preview tab is a tab panel, not part of a tab button", () => {
  // Found in Chromium: the Preview toolbar and iframe draw on top of the tab strip (toolbar at y=7 over the tabs at y=8, "Fill" iframe
  // 0 px wide), and clicking the Preview tab hits the toolbar's "Close preview" trash can, which stops the preview.
  // workspace.panel.tsx renders <PreviewTab> inside the TABS.map that builds the tab buttons; the pane loop has no preview pane.
  // The tab is now "Browser" (id `preview`, 627bf937) and its content is <WorkspaceBrowser>, still rendered in the pane loop.
  test("<WorkspaceBrowser> is rendered inside the preview tabpanel, after the tab strip", async () => {
    const src = await Bun.file(new URL("../src/web/components/workspace.panel.tsx", import.meta.url)).text();
    const at = src.indexOf("<WorkspaceBrowser");
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeGreaterThan(src.indexOf("-pane-${t.id}"));
  });
});

describe("QA: console output printed while the page loads is kept", () => {
  // Found in Chromium: a page that calls console.log / console.error while it loads showed only its later error in the Console panel.
  // The injected client posts {kind:"load"} on window `load` (workspace.preview.client.ts) and the panel clears its log on "load"
  // (workspace.preview.tsx:40), which wipes everything logged before the load event.
  test("a console line sent before the load event is still in the log after it", () => {
    const sent: { kind: string; text: string }[] = [];
    const listeners: Record<string, (() => void)[]> = {};
    const con: Record<string, (...a: unknown[]) => void> = { log() {}, info() {}, warn() {}, error() {} };
    const win = { parent: { postMessage: (m: { kind: string; text: string }) => sent.push(m) }, addEventListener: (n: string, f: () => void) => (listeners[n] ??= []).push(f) };
    new Function("window", "console", "location", CLIENT_SOURCE)(win, con, { href: "http://x/" });
    con.log!("early line");
    for (const f of listeners.load ?? []) f(); // the browser's load event
    // The panel's reducer: "load" empties the log, other kinds append.
    const log = sent.reduce<string[]>((l, m) => (m.kind === "load" ? [] : [...l, m.text]), []);
    expect(log).toContain("early line");
  });
});

describe("QA: a dev server killed by a signal is reported as stopped", () => {
  // Found in Chromium: `kill -9` on the dev server ended the shell as "exited by SIGKILL" (code null). No crash toast and no
  // Restart suggestion appeared: suggest() skips `exit.code == null` and the toast effect needs a truthy `exit.code`.
  const killed: ShellInfo = { id: "s1", root: "/p", title: "npm run dev", command: "npm run dev", startedAt: "t", state: "exited", exit: { code: null, signal: "SIGKILL" }, ports: [] };
  test("suggest() offers Restart for a shell that exited by a signal", () => {
    const out = suggest({ detect: null, previews: [], shells: [killed], hints: [] });
    expect(out.flatMap((s) => s.actions.map((a) => a.label))).toContain("Restart");
  });
  test("the crash toast also fires for a signal exit", async () => {
    // The effect lives in useShellCrashToast (workspace.panel.notices.ts) since the panel was split.
    const src = await Bun.file(new URL("../src/web/lib/workspace.panel.notices.ts", import.meta.url)).text();
    // Its own effect: the file's first useEffect is the agent-input toast (useAgentInputToast, e308214b).
    const at = src.indexOf("useEffect(", src.indexOf("function useShellCrashToast("));
    expect(at).toBeGreaterThan(-1);
    expect(src.slice(at, src.indexOf("toast({", at))).toContain("exit?.signal");
  });
});
