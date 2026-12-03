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

const siteDark = () => (document.documentElement.dataset.theme ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")) === "dark";
const themeName = () => (siteDark() ? "vs-dark" : "vs");

/** Keeps every editor's theme in step with the site (OS setting or `<html data-theme>`); returns the stop function. */
function followTheme(): () => void {
  const apply = () => monaco.editor.setTheme(themeName());
  const obs = new MutationObserver(apply);
  obs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  const os = matchMedia("(prefers-color-scheme: dark)");
  os.addEventListener("change", apply);
  return () => { obs.disconnect(); os.removeEventListener("change", apply); };
}

const BASE_OPTIONS = { theme: themeName(), automaticLayout: true, minimap: { enabled: false }, scrollBeyondLastLine: false, fontSize: 14, tabSize: 2, fixedOverflowWidgets: true, wordWrap: "on" } as const;
let seq = 0;
/** A model whose URI ends in the file name, so Monaco picks the language from the extension. */
const modelFor = (value: string, path: string) => monaco.editor.createModel(value, undefined, monaco.Uri.from({ scheme: "inmemory", path: `/${++seq}/${path}` }));

export interface EditorHandle {
  getValue(): string;
  setValue(v: string): void;
  onChange(cb: (v: string) => void): void;
  onSave(cb: () => void): void;
  focus(): void;
  dispose(): void;
}

/** Mounts a text editor for `path` in `el` (the language comes from the file name); Cmd/Ctrl+S calls the `onSave` callback. */
export function mountEditor(el: HTMLElement, opts: { value: string; path: string; readOnly?: boolean; ariaLabel?: string }): EditorHandle {
  const model = modelFor(opts.value, opts.path);
  const editor = monaco.editor.create(el, { ...BASE_OPTIONS, model, readOnly: opts.readOnly ?? false, ariaLabel: opts.ariaLabel ?? opts.path, lineNumbers: "on" });
  const stop = followTheme();
  let change: (v: string) => void = () => {};
  let save: () => void = () => {};
  editor.onDidChangeModelContent(() => change(editor.getValue()));
  editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => save());
  return {
    getValue: () => editor.getValue(),
    setValue: (v) => editor.setValue(v),
    onChange: (cb) => { change = cb; },
    onSave: (cb) => { save = cb; },
    focus: () => editor.focus(),
    dispose() { stop(); editor.dispose(); model.dispose(); },
  };
}

/** Mounts a read-only diff of `before` against `after` (inline on a narrow `el`, side by side on a wide one). */
export function mountDiff(el: HTMLElement, opts: { before: string; after: string; path: string }): { dispose(): void } {
  const original = modelFor(opts.before, opts.path);
  const modified = modelFor(opts.after, opts.path);
  const editor = monaco.editor.createDiffEditor(el, { ...BASE_OPTIONS, readOnly: true, originalEditable: false, renderSideBySide: el.clientWidth >= 640, renderSideBySideInlineBreakpoint: 640, ariaLabel: `Changes in ${opts.path}` });
  editor.setModel({ original, modified });
  const stop = followTheme();
  return { dispose() { stop(); editor.dispose(); original.dispose(); modified.dispose(); } };
}
