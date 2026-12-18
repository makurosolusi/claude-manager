// The "/" menu of the note editor: what it offers and how typing narrows it. The editor bundle maps `id` to the command it runs.

export type SlashId = "h1" | "h2" | "h3" | "bullet" | "numbered" | "todo" | "quote" | "code" | "table" | "divider" | "image";
export interface SlashItem { id: SlashId; label: string; hint: string; /** Extra words that also find the item. */ keywords: string }

export const SLASH_ITEMS: readonly SlashItem[] = [
  { id: "h1", label: "Heading 1", hint: "Big section title", keywords: "title h1 #" },
  { id: "h2", label: "Heading 2", hint: "Section title", keywords: "h2 ##" },
  { id: "h3", label: "Heading 3", hint: "Small section title", keywords: "h3 ###" },
  { id: "bullet", label: "Bulleted list", hint: "A simple list", keywords: "ul list unordered" },
  { id: "numbered", label: "Numbered list", hint: "A list in order", keywords: "ol list ordered" },
  { id: "todo", label: "Checklist", hint: "Action items you can tick; turn one into a task", keywords: "todo task check action" },
  { id: "quote", label: "Quote", hint: "Set a passage apart", keywords: "blockquote" },
  { id: "code", label: "Code block", hint: "Monospaced text", keywords: "pre snippet" },
  { id: "table", label: "Table", hint: "3 by 3 with a header row", keywords: "grid rows columns" },
  { id: "divider", label: "Divider", hint: "A line between parts", keywords: "hr rule line" },
  { id: "image", label: "Image", hint: "Upload a picture from your computer", keywords: "picture photo upload" },
];

/** The items whose label or keywords start a word with `query` (case-insensitive); the whole menu for an empty query. Label matches come first. */
export function filterSlash(query: string, items: readonly SlashItem[] = SLASH_ITEMS): SlashItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...items];
  const starts = (text: string) => text.toLowerCase().split(/\s+/).some((w) => w.startsWith(q));
  const byLabel = items.filter((i) => starts(i.label));
  return [...byLabel, ...items.filter((i) => !byLabel.includes(i) && starts(i.keywords))];
}

/** The next highlighted row for an arrow key, wrapping at both ends; `count` 0 keeps 0. */
export const stepSlash = (index: number, key: "ArrowDown" | "ArrowUp", count: number): number =>
  count === 0 ? 0 : key === "ArrowDown" ? (index + 1) % count : (index - 1 + count) % count;
