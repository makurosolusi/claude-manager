import type { EtagSource, Field, Op } from "./control.types.ts";

// Operations on notes (markdown files the host writes). They go through the same routes as the Notes page; the image upload is the
// page's alone (see EXEMPT in ops.catalog.ts).

const N = "/api/notes";
const text = (name: string, o: Partial<Field> = {}): Field => ({ name, type: "text", ...o });
/** A write that edits a note is checked against the etag the page read with the note. */
const NOTE_ETAG: EtagSource = { path: (v) => `${N}/${v.id}`, pick: (b) => b.etag as string | undefined };
const TEMPLATES = ["meeting", "idea", "daily", "none"];

export const NOTE_OPS: readonly Op[] = [
  { id: "notes.list", method: "GET", path: N, summary: "List or search notes (--q full-text), newest first, pinned first",
    fields: [text("project", { hint: "key|_global" }), text("tag"), text("kind", { values: ["recording", "voice", "text"] }), text("by", { values: ["me", "managers", "workers"] }), { name: "pinned", type: "bool" }, text("q"), { name: "trashed", type: "bool" }, { name: "limit", type: "int" }, { name: "offset", type: "int" }] },
  { id: "notes.get", method: "GET", path: `${N}/:id`, summary: "One note: its text, tags and etag" },
  { id: "notes.versions", method: "GET", path: `${N}/:id/history`, summary: "The saved versions of a note, newest first" },
  { id: "notes.create", method: "POST", path: N, summary: "Create a note, empty or from a template (meeting, idea, daily)",
    fields: [text("title"), text("template", { values: TEMPLATES }), { name: "body", type: "file" }, { name: "tags", type: "list" }, text("project", { hint: "key|_global" })] },
  { id: "notes.edit", method: "PUT", path: `${N}/:id`, summary: "Change a note's title, text or tags (409 when it changed since you read it)", etag: NOTE_ETAG,
    fields: [text("title"), { name: "body", type: "file" }, { name: "tags", type: "list" }, { name: "pinned", type: "bool" }] },
  { id: "notes.pin", method: "POST", path: `${N}/:id/pin`, summary: "Pin or unpin a note", fields: [{ name: "pinned", type: "bool", required: true }] },
  { id: "notes.tags", method: "POST", path: `${N}/:id/tags`, summary: "Set a note's tags", fields: [{ name: "tags", type: "list", required: true }] },
  { id: "notes.trash", method: "POST", path: `${N}/:id/trash`, summary: "Move a note to the trash (notes.restore brings it back)", body: () => ({}) },
  { id: "notes.restore", method: "POST", path: `${N}/:id/restore`, summary: "Bring a trashed note back", body: () => ({}) },
  { id: "notes.version-restore", method: "POST", path: `${N}/:id/versions/:ts/restore`, summary: "Put an earlier version back (the current text is kept as a version)", body: () => ({}) },
  { id: "notes.summarise", method: "POST", path: `${N}/:id/summarise`, summary: "The note's text, cut to 8000 characters, to send to a manager for a summary", body: () => ({}) },
  { id: "notes.promote", method: "POST", path: `${N}/:id/promote`, summary: "Turn a note into a research or plan file with a board card",
    fields: [text("kind", { required: true, values: ["research", "plan"] }), text("cwd", { required: true, hint: "dir" })] },
  { id: "notes.item-task", method: "POST", path: `${N}/:id/items/:key/task`, summary: "Make a checklist line of a note a task (its (T-n) is written into the note)", fields: [text("cwd", { hint: "dir" })] },
  { id: "notes.decision-brain", method: "POST", path: `${N}/:id/decisions/:key/brain`, summary: "Add a decision of a note to the project brain", body: () => ({}) },
];
