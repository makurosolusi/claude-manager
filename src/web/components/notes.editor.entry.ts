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
import { StarterKit } from "@tiptap/starter-kit";
import { Suggestion } from "@tiptap/suggestion";
import { addImages, imageFiles, NOTE_IMAGE_TYPES } from "../lib/notes.image.ts";
import { filterSlash, type SlashId, type SlashItem } from "../lib/notes.slash.ts";
import "./notes.editor.css";

export type EditorCommand = SlashId | "bold" | "italic" | "strike" | "inlineCode" | "undo" | "redo";

/** What the "/" menu needs to draw itself; `pick` runs the item and removes the typed "/word". */
export interface SlashView { items: SlashItem[]; rect: DOMRect | null; pick: (item: SlashItem) => void }
export interface NotesEditorOptions {
  element: HTMLElement;
  markdown: string;
  placeholder: string;
  editable: boolean;
  onChange: (markdown: string) => void;
  /** The selection or formatting changed: the toolbar redraws. */
  onTransaction: () => void;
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

/** Starts the editor in `o.element`. */
export function createNotesEditor(o: NotesEditorOptions): NotesEditorHandle {
  let editor: Editor;
  // What the editor made of the markdown on start (it may rewrite it): reporting that same text is not an edit, so opening a note saves nothing.
  let reported: string | null = null;
  const insertImage = (url: string, alt: string) => editor.chain().focus().setImage({ src: url, alt }).run();
  const upload = (files: File[]) => void addImages(files, o.upload, insertImage, o.onProblem);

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
        items: ({ query }) => filterSlash(query),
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

  editor = new Editor({
    element: o.element,
    editable: o.editable,
    content: o.markdown,
    contentType: "markdown",
    extensions: [
      StarterKit.configure({ link: { openOnClick: false, autolink: true, HTMLAttributes: { rel: "noopener noreferrer", target: "_blank" } } }),
      Markdown, TaskList, TaskItem.configure({ nested: true }), Table.configure({ resizable: false }), TableRow, TableHeader, TableCell,
      Image.configure({ allowBase64: false }), Placeholder.configure({ placeholder: o.placeholder }), slash,
    ],
    editorProps: {
      attributes: { class: "notes-prose", "aria-label": "Note text", spellcheck: "true" },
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
    focus: () => editor.commands.focus(),
    destroy: () => editor.destroy(),
  };
}
