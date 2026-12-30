// Built and served on its own by src/server/monaco.assets.ts (MONACO_ENTRY) and loaded on demand by the Workspace editor,
// so Monaco (JS, CSS, worker) is never part of the dashboard bundle. Slim build: the core editor, the diff editor and the
// features a text editor needs, plus Monarch (client-side) tokenizers. No language workers: no completion or type errors.
import * as monaco from "monaco-editor/editor/editor.api.js";
import "monaco-editor/features/codicon/register.js";
import "monaco-editor/features/codeEditor/register.js";
import "monaco-editor/features/diffEditor/register.js";
import "monaco-editor/features/bracketMatching/register.js";
import "monaco-editor/features/clipboard/register.js";
import "monaco-editor/features/comment/register.js";
import "monaco-editor/features/contextmenu/register.js";
import "monaco-editor/features/cursorUndo/register.js";
import "monaco-editor/features/find/register.js";
import "monaco-editor/features/folding/register.js";
import "monaco-editor/features/hover/register.js";
import "monaco-editor/features/indentation/register.js";
import "monaco-editor/features/linesOperations/register.js";
import "monaco-editor/features/multicursor/register.js";
import "monaco-editor/features/readOnlyMessage/register.js";
import "monaco-editor/features/toggleTabFocusMode/register.js";
import "monaco-editor/features/wordOperations/register.js";
import "monaco-editor/editor/browser/coreCommands.js";
import "monaco-editor/editor/common/standaloneStrings.js";
import "monaco-editor/languages/definitions/typescript/register.js";
import "monaco-editor/languages/definitions/javascript/register.js";
import "monaco-editor/languages/definitions/css/register.js";
import "monaco-editor/languages/definitions/scss/register.js";
import "monaco-editor/languages/definitions/html/register.js";
import "monaco-editor/languages/definitions/markdown/register.js";
import "monaco-editor/languages/definitions/python/register.js";
import "monaco-editor/languages/definitions/yaml/register.js";
import "monaco-editor/languages/definitions/xml/register.js";
import "monaco-editor/languages/definitions/shell/register.js";
import "monaco-editor/languages/definitions/sql/register.js";
import "monaco-editor/languages/definitions/go/register.js";
import "monaco-editor/languages/definitions/rust/register.js";
import "monaco-editor/languages/definitions/java/register.js";
import "monaco-editor/languages/definitions/ini/register.js";
import "monaco-editor/languages/definitions/dockerfile/register.js";

import { followTheme, MENU_COLORS, menuThemeColors } from "../lib/workspace.monaco.menu.ts";
import { EDITOR_SCROLLBAR } from "../lib/workspace.editor.wrap.ts";

/** Built next to this module by src/server/monaco.assets.ts (MONACO_PREFIX + the worker's entry name). */
const EDITOR_WORKER_URL = "/assets/monaco/editor.worker.js";

(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker: () => new Worker(EDITOR_WORKER_URL, { type: "module", name: "monaco-editor-worker" }),
};

// JSON ships with a language worker in Monaco; a small Monarch grammar gives colours without it.
monaco.languages.register({ id: "json", extensions: [".json", ".jsonc", ".webmanifest"], aliases: ["JSON"] });
monaco.languages.setMonarchTokensProvider("json", {
  tokenizer: {
    root: [
      [/"(?:[^"\\]|\\.)*"(?=\s*:)/, "type"], [/"(?:[^"\\]|\\.)*"/, "string"], [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, "number"],
      [/\b(?:true|false|null)\b/, "keyword"], [/\/\/.*$/, "comment"], [/\/\*/, "comment", "@comment"],
    ],
    comment: [[/[^*/]+/, "comment"], [/\*\//, "comment", "@pop"], [/[*/]/, "comment"]],
  },
});

monaco.editor.defineTheme("cm-dark", { base: "vs-dark", inherit: true, rules: [], colors: menuThemeColors(MENU_COLORS.dark) });
monaco.editor.defineTheme("cm-light", { base: "vs", inherit: true, rules: [], colors: menuThemeColors(MENU_COLORS.light) });

const BASE_OPTIONS = { automaticLayout: true, minimap: { enabled: false }, scrollBeyondLastLine: false, fontSize: 13, lineHeight: 20, tabSize: 2, fixedOverflowWidgets: true, padding: { top: 8 }, renderLineHighlight: "line", scrollbar: { verticalScrollbarSize: EDITOR_SCROLLBAR, horizontalScrollbarSize: 10 } } as const;
let seq = 0;
/** A model whose URI ends in the file name, so Monaco picks the language from the extension. */
const modelFor = (value: string, path: string) => monaco.editor.createModel(value, undefined, monaco.Uri.from({ scheme: "inmemory", path: `/${++seq}/${path}` }));

export interface EditorHandle {
  getValue(): string;
  setValue(v: string): void;
  onChange(cb: (v: string) => void): void;
  onSave(cb: () => void): void;
  /** Swaps the whole text as one edit that Undo can step back over (setValue would clear the undo stack). */
  replaceKeepingUndo(text: string): void;
  revealLine(line: number): void;
  /** Scrolls to a pixel position, as a scrolled plain view had it. */
  scrollTo(top: number, left: number): void;
  focus(): void;
  /** Re-measures the host element now (after it was hidden) and scrolls back to the first column when the text fits. */
  relayout(): void;
  dispose(): void;
}

/** Focuses the tab of the file panel that holds `el` (the tabpanel's aria-labelledby names it); false when there is none. */
export function leaveEditor(el: Element): boolean {
  const tab = document.getElementById(el.closest('[role="tabpanel"]')?.getAttribute("aria-labelledby") ?? "");
  tab?.focus();
  return tab !== null;
}

/** Mounts a text editor for `path` in `el` (the language comes from the file name); Cmd/Ctrl+S calls the `onSave` callback.
 *  Lines do not wrap unless `wordWrap` (prose such as Markdown), so line numbers stay one per source line in code. */
export function mountEditor(el: HTMLElement, opts: { value: string; path: string; readOnly?: boolean; ariaLabel?: string; wordWrap?: boolean }): EditorHandle {
  const model = modelFor(opts.value, opts.path);
  const editor = monaco.editor.create(el, { ...BASE_OPTIONS, model, readOnly: opts.readOnly ?? false, ariaLabel: opts.ariaLabel ?? opts.path, lineNumbers: "on", wordWrap: opts.wordWrap ? "on" : "off" });
  const stop = followTheme(monaco.editor.setTheme);
  let change: (v: string) => void = () => {};
  let save: () => void = () => {};
  editor.onDidChangeModelContent(() => change(editor.getValue()));
  // An action, not addCommand: addCommand keybindings are global in standalone Monaco, so with several editors open (tabs)
  // Cmd+S would save whichever editor was created last. An action's keybinding only fires in its own focused editor.
  editor.addAction({ id: "workspace.save", label: "Save", keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS], run: () => save() });
  // Tab indents, so the keyboard would be trapped here: Esc moves focus to this file's tab, unless a widget of Monaco's own
  // (suggest, find, rename, parameter hints, snippet) is open and needs the Esc to close itself.
  editor.addAction({
    id: "workspace.leave", label: "Leave the editor", keybindings: [monaco.KeyCode.Escape],
    precondition: "!suggestWidgetVisible && !findWidgetVisible && !renameInputVisible && !parameterHintsVisible && !inSnippetMode && !editorHasSelection",
    run: () => { leaveEditor(el); },
  });
  return {
    getValue: () => editor.getValue(),
    setValue: (v) => editor.setValue(v),
    onChange: (cb) => { change = cb; },
    onSave: (cb) => { save = cb; },
    replaceKeepingUndo(text) {
      if (text === model.getValue()) return;
      const cursor = editor.getSelections();
      model.pushStackElement();
      model.pushEditOperations(cursor, [{ range: model.getFullModelRange(), text }], () => cursor);
      model.pushStackElement();
    },
    revealLine: (line) => editor.revealLineInCenter(line),
    scrollTo: (top, left) => editor.setScrollPosition({ scrollTop: top, scrollLeft: left }),
    focus: () => editor.focus(),
    relayout() {
      editor.layout();
      if (editor.getScrollWidth() <= editor.getLayoutInfo().contentWidth) editor.setScrollLeft(0);
    },
    dispose() { stop(); editor.dispose(); model.dispose(); },
  };
}

export interface DiffHandle { setSideBySide(on: boolean): void; dispose(): void }

/** Mounts a read-only diff of `before` against `after`, side by side or inline as the owner picked (no automatic switch by width). */
export function mountDiff(el: HTMLElement, opts: { before: string; after: string; path: string; sideBySide: boolean; ariaLabel: string }): DiffHandle {
  const original = modelFor(opts.before, opts.path);
  const modified = modelFor(opts.after, opts.path);
  const editor = monaco.editor.createDiffEditor(el, { ...BASE_OPTIONS, readOnly: true, originalEditable: false, renderSideBySide: opts.sideBySide, useInlineViewWhenSpaceIsLimited: false, ariaLabel: opts.ariaLabel });
  editor.setModel({ original, modified });
  const stop = followTheme(monaco.editor.setTheme);
  return {
    setSideBySide: (on) => editor.updateOptions({ renderSideBySide: on }),
    dispose() { stop(); editor.dispose(); original.dispose(); modified.dispose(); },
  };
}
