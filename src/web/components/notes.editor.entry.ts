// The note editor: TipTap over markdown. This is the entry of the lazy "notes editor" bundle (src/server/notes.editor.assets.ts); the
// dashboard loads it from /assets/notes/ only when a note opens (lib/notes.load.ts), so the main bundle does not carry it. No React here:
// the page draws the toolbar and the "/" menu and talks to this through the handle.
import { Editor, Extension, type ChainedCommands } from "@tiptap/core";
import { Markdown } from "@tiptap/markdown";
import { Image } from "@tiptap/extension-image";
import { Placeholder } from "@tiptap/extension-placeholder";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import { TaskItem } from "@tiptap/extension-task-item";
import { TaskList } from "@tiptap/extension-task-list";
import type { Node } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { StarterKit } from "@tiptap/starter-kit";
import { Suggestion } from "@tiptap/suggestion";
import { addImages, imageFiles, NOTE_IMAGE_TYPES, type ImageWords } from "../lib/notes.image.ts";
import { filterSlash, type SlashId, type SlashItem } from "../lib/notes.slash.ts";
import "./notes.editor.css";

export type EditorCommand = SlashId | "bold" | "italic" | "strike" | "inlineCode" | "undo" | "redo";

/** What the "/" menu needs to draw itself; `pick` runs the item and removes the typed "/word". */
export interface SlashView { items: SlashItem[]; rect: DOMRect | null; pick: (item: SlashItem) => void }
/** Where a bullet was said: `text` is the bullet as the summary wrote it, `n` the segment, `label` and `title` what its button shows. */
export interface SaidMark { text: string; n: number; label: string; title: string }
export interface NotesEditorOptions {
  element: HTMLElement;
  markdown: string;
  placeholder: string;
  /** What a screen reader hears; the page sends them in its language (this bundle has none of its own). */
  labels: { text: string; task: (text: string) => string; slash: readonly SlashItem[]; image: ImageWords };
  editable: boolean;
  onChange: (markdown: string) => void;
  /** The selection or formatting changed: the toolbar redraws. */
  onTransaction: () => void;
  /** The time button of a bullet was clicked: segment `n`. */
  onSaid: (n: number) => void;
  /** Saves one picture and answers its URL (the page's upload call). */
  upload: (file: File) => Promise<{ url: string }>;
  onProblem: (message: string) => void;
  slash: { open: (v: SlashView) => void; update: (v: SlashView) => void; close: () => void; key: (key: string) => boolean };
}

export interface NotesEditorHandle {
  markdown: () => string;
  /** Replaces the whole text without counting as an edit (loading another note or the version on disk). */
  setMarkdown: (markdown: string) => void;
  setEditable: (on: boolean) => void;
  run: (cmd: EditorCommand) => void;
  isActive: (cmd: EditorCommand | "link") => boolean;
  linkHref: () => string | null;
  /** Links the selection to `href`, or removes the link when null. */
  setLink: (href: string | null) => void;
  addImages: (files: File[]) => void;
  /** Puts plain words where the cursor is, or in a new paragraph at the end when the owner has not clicked into the text yet. */
  insertText: (text: string) => void;
  /** Shows a time button after each bullet that one of `marks` names, in place of those that are shown. */
  setSaid: (marks: readonly SaidMark[]) => void;
  focus: () => void;
  destroy: () => void;
}

const BLOCKS: Record<Exclude<SlashId, "image">, (c: ChainedCommands) => ChainedCommands> = {
  h1: (c) => c.setNode("heading", { level: 1 }),
  h2: (c) => c.setNode("heading", { level: 2 }),
  h3: (c) => c.setNode("heading", { level: 3 }),
  bullet: (c) => c.toggleBulletList(),
  numbered: (c) => c.toggleOrderedList(),
  todo: (c) => c.toggleTaskList(),
  quote: (c) => c.toggleBlockquote(),
  code: (c) => c.toggleCodeBlock(),
  table: (c) => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }),
  divider: (c) => c.setHorizontalRule(),
};
const MARKS: Record<"bold" | "italic" | "strike" | "inlineCode" | "undo" | "redo", (c: ChainedCommands) => ChainedCommands> = {
  bold: (c) => c.toggleBold(), italic: (c) => c.toggleItalic(), strike: (c) => c.toggleStrike(), inlineCode: (c) => c.toggleCode(), undo: (c) => c.undo(), redo: (c) => c.redo(),
};
const ACTIVE: Partial<Record<EditorCommand, [string, Record<string, unknown>?]>> = {
  h1: ["heading", { level: 1 }], h2: ["heading", { level: 2 }], h3: ["heading", { level: 3 }], bullet: ["bulletList"], numbered: ["orderedList"], todo: ["taskList"], quote: ["blockquote"], code: ["codeBlock"], table: ["table"],
  bold: ["bold"], italic: ["italic"], strike: ["strike"], inlineCode: ["code"],
};

/** A file chooser for pictures; `done` gets the chosen files. */
function choosePictures(done: (files: File[]) => void): void {
  const input = Object.assign(document.createElement("input"), { type: "file", accept: NOTE_IMAGE_TYPES.join(","), multiple: true });
  input.onchange = () => done(imageFiles(input.files));
  input.click();
}

// --- where a bullet was said: a button drawn behind it. It is a decoration, not a part of the document, so it is in no saved or copied text.

/** `pos`: where the words of the bullet start. */
interface Placed { pos: number; mark: SaidMark }
const saidKey = new PluginKey<Placed[]>("saidAt");
const BULLETS: ReadonlySet<string> = new Set(["listItem", "taskItem"]);
/** Written behind a bullet by the host when it became a card, so it is no edit of the owner. */
const TASK_NO = / \(T-\d+\)$/;

/** The words of the bullet whose text starts at `pos`; null when that is no bullet. */
function bulletAt(doc: Node, pos: number): string | null {
  const at = doc.resolve(pos);
  return at.depth > 1 && at.parent.isTextblock && BULLETS.has(at.node(-1).type.name) && at.index(-1) === 0 ? at.parent.textContent.replace(TASK_NO, "") : null;
}

/** Bullets and marks with the same words belong together, both in the order of the note: so the mark after the last one placed comes first. */
function placeSaid(doc: Node, marks: readonly SaidMark[]): Placed[] {
  const used = new Set<number>(), out: Placed[] = [];
  let last = -1;
  doc.descendants((node, before) => {
    const words = node.isTextblock ? bulletAt(doc, before + 1) : null;
    if (words === null) return;
    const same = [...marks.keys()].filter((i) => !used.has(i) && marks[i]!.text === words);
    const i = same.find((n) => n > last) ?? same[0];
    if (i === undefined) return;
    used.add(last = i);
    out.push({ pos: before + 1, mark: marks[i]! });
  });
  return out;
}

function saidButton(mark: SaidMark, onSaid: (n: number) => void): HTMLElement {
  const el = document.createElement("button");
  el.type = "button";
  el.className = "note-said";
  el.textContent = el.ariaLabel = mark.label;
  el.title = mark.title;
  el.onmousedown = (e) => e.preventDefault(); // the cursor stays where it is
  el.onclick = () => onSaid(mark.n);
  return el;
}

/** The buttons follow their bullets; one goes as soon as the words of its bullet change. */
export const saidPlugin = (onSaid: (n: number) => void) => new Plugin<Placed[]>({
  key: saidKey,
  state: {
    init: () => [],
    apply: (tr, was) => {
      const marks = tr.getMeta(saidKey) as readonly SaidMark[] | undefined;
      if (marks) return placeSaid(tr.doc, marks);
      if (!tr.docChanged) return was;
      return was.flatMap(({ pos, mark }) => {
        const to = tr.mapping.mapResult(pos);
        return !to.deleted && bulletAt(tr.doc, to.pos) === mark.text ? [{ pos: to.pos, mark }] : [];
      });
    },
  },
  props: {
    decorations: (state) => DecorationSet.create(state.doc, saidIn(state).map(({ pos, mark }) =>
      Decoration.widget(state.doc.resolve(pos).end(), () => saidButton(mark, onSaid), { side: 1, key: JSON.stringify(mark), stopEvent: () => true, ignoreSelection: true }))),
  },
});
export const saidIn = (state: EditorState): readonly Placed[] => saidKey.getState(state) ?? [];
/** TipTap adds an empty paragraph after a list that ends the text, on the first step that lacks this mark (`skipTrailingNodeMeta`). */
const NO_TRAILING = "skipTrailingNode";
/** The step that shows the buttons of `marks`. It changes nothing in the document, so opening a note still saves nothing. */
export const saidStep = (state: EditorState, marks: readonly SaidMark[]): Transaction => state.tr.setMeta(saidKey, marks).setMeta(NO_TRAILING, true);

/** What a note can hold, read from and written as markdown. */
export const NOTE_FORMAT = [
  StarterKit.configure({ link: { openOnClick: false, autolink: true, HTMLAttributes: { rel: "noopener noreferrer", target: "_blank" } } }),
  Markdown, TaskList, TaskItem.configure({ nested: true }), Table.configure({ resizable: false }), TableRow, TableHeader, TableCell,
  Image.configure({ allowBase64: false }),
];

/** Starts the editor in `o.element`. */
export function createNotesEditor(o: NotesEditorOptions): NotesEditorHandle {
  let editor: Editor;
  // What the editor made of the markdown on start (it may rewrite it): reporting that same text is not an edit, so opening a note saves nothing.
  let reported: string | null = null;
  const insertImage = (url: string, alt: string) => editor.chain().focus().setImage({ src: url, alt }).run();
  const upload = (files: File[]) => void addImages(files, o.upload, insertImage, o.onProblem, o.labels.image);

  let placed = false; // the owner has put the cursor somewhere
  const insertText = (text: string) => {
    const { doc, selection } = editor.state;
    const chain = editor.chain();
    if (!placed && !editor.isEmpty) {
      chain.insertContentAt(doc.content.size, { type: "paragraph", content: [{ type: "text", text }] }).focus("end").run();
      return;
    }
    // After a selection, not over it: words that are heard never replace words that are written.
    const at = selection.$to;
    const { parent, parentOffset: i } = at;
    const before = parent.isTextblock && i > 0 ? parent.textBetween(i - 1, i, " ", " ") : " ";
    const after = parent.isTextblock && i < parent.content.size ? parent.textBetween(i, i + 1, " ", " ") : " ";
    const words = `${/\s/.test(before) ? "" : " "}${text}${/[\s.,;:!?)]/.test(after) ? "" : " "}`;
    chain.insertContentAt(at.pos, { type: "text", text: words }).focus().run();
  };

  const run = (cmd: EditorCommand) => {
    if (cmd === "image") { choosePictures(upload); return; }
    const chain = editor.chain().focus();
    (cmd in BLOCKS ? BLOCKS[cmd as keyof typeof BLOCKS] : MARKS[cmd as keyof typeof MARKS])(chain).run();
  };

  const slash = Extension.create({
    name: "slashMenu",
    addProseMirrorPlugins() {
      return [Suggestion<SlashItem, SlashItem>({
        editor: this.editor,
        char: "/",
        items: ({ query }) => filterSlash(query, o.labels.slash),
        command: ({ editor: e, range, props }) => {
          e.chain().focus().deleteRange(range).run();
          run(props.id);
        },
        render: () => {
          const view = (p: { items: SlashItem[]; clientRect?: (() => DOMRect | null) | null; command: (i: SlashItem) => void }): SlashView => ({ items: p.items, rect: p.clientRect?.() ?? null, pick: p.command });
          return {
            onStart: (p) => o.slash.open(view(p)),
            onUpdate: (p) => o.slash.update(view(p)),
            onExit: () => o.slash.close(),
            onKeyDown: ({ event }) => o.slash.key(event.key),
          };
        },
      })];
    },
  });

  const said = Extension.create({ name: "saidAt", addProseMirrorPlugins: () => [saidPlugin(o.onSaid)] });

  editor = new Editor({
    element: o.element,
    editable: o.editable,
    content: o.markdown,
    contentType: "markdown",
    extensions: [...NOTE_FORMAT.map((e) => (e.name === "taskItem" ? TaskItem.configure({ nested: true, a11y: { checkboxLabel: (node) => o.labels.task(node.textContent) } }) : e)), Placeholder.configure({ placeholder: o.placeholder }), slash, said],
    editorProps: {
      attributes: { class: "notes-prose", "aria-label": o.labels.text, spellcheck: "true" },
      handlePaste: (_v, e) => { const f = imageFiles(e.clipboardData?.files); if (!f.length) return false; upload(f); return true; },
      handleDrop: (_v, e) => { const f = imageFiles(e.dataTransfer?.files); if (!f.length) return false; e.preventDefault(); upload(f); return true; },
    },
    onUpdate: ({ editor: e }) => {
      const md = e.getMarkdown();
      if (reported === null || md === reported) return; // null: still starting
      reported = md;
      o.onChange(md);
    },
    onFocus: () => { placed = true; },
    onTransaction: () => o.onTransaction(),
  });

  reported = editor.getMarkdown();

  return {
    markdown: () => editor.getMarkdown(),
    setMarkdown: (md) => editor.commands.setContent(md, { contentType: "markdown", emitUpdate: false }),
    setEditable: (on) => editor.setEditable(on),
    run,
    isActive: (cmd) => (cmd === "link" ? editor.isActive("link") : ACTIVE[cmd] ? editor.isActive(...(ACTIVE[cmd] as [string, Record<string, unknown>?])) : false),
    linkHref: () => (editor.getAttributes("link").href as string | undefined) ?? null,
    setLink: (href) => { const c = editor.chain().focus().extendMarkRange("link"); (href ? c.setLink({ href }) : c.unsetLink()).run(); },
    addImages: upload,
    insertText,
    setSaid: (marks) => editor.view.dispatch(saidStep(editor.state, marks)),
    focus: () => editor.commands.focus(),
    destroy: () => editor.destroy(),
  };
}
