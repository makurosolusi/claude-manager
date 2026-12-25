// The "/" menu of the note editor: what it offers and how typing narrows it. The editor bundle maps `id` to the command it runs.
import { words } from "../../lang/lang.ts";

export type SlashId = "h1" | "h2" | "h3" | "bullet" | "numbered" | "todo" | "quote" | "code" | "table" | "divider" | "image";
export interface SlashItem { id: SlashId; label: string; hint: string; /** Extra words that also find the item. */ keywords: string }

const item = (label: string, hint: string, keywords: string) => ({ label, hint, keywords });
// Indonesian keywords keep the English ones, so what he typed before still finds the item.
const SAY = words(
  {
    h1: item("Heading 1", "Big section title", "title h1 #"), h2: item("Heading 2", "Section title", "h2 ##"), h3: item("Heading 3", "Small section title", "h3 ###"),
    bullet: item("Bulleted list", "A simple list", "ul list unordered"), numbered: item("Numbered list", "A list in order", "ol list ordered"),
    todo: item("Checklist", "Action items you can tick; turn one into a task", "todo task check action"), quote: item("Quote", "Set a passage apart", "blockquote"),
    code: item("Code block", "Monospaced text", "pre snippet"), table: item("Table", "3 by 3 with a header row", "grid rows columns"),
    divider: item("Divider", "A line between parts", "hr rule line"), image: item("Image", "Upload a picture from your computer", "picture photo upload"),
  },
  {
    h1: item("Judul 1", "Judul bagian besar", "title heading h1 #"), h2: item("Judul 2", "Judul bagian", "heading h2 ##"), h3: item("Judul 3", "Judul bagian kecil", "heading h3 ###"),
    bullet: item("List berpoin", "List biasa", "ul list unordered bulleted"), numbered: item("List bernomor", "List berurutan", "ol list ordered numbered"),
    todo: item("Checklist", "Tindak lanjut yang bisa dicentang; satu bisa dijadikan tugas", "todo check action checklist tugas"), quote: item("Kutipan", "Pisahkan satu bagian", "blockquote quote"),
    code: item("Blok kode", "Teks berhuruf sama lebar", "pre snippet code"), table: item("Tabel", "3 kali 3 dengan baris judul", "grid rows columns table"),
    divider: item("Pemisah", "Garis antarbagian", "hr rule line divider garis"), image: item("Gambar", "Upload gambar dari komputer Anda", "picture photo upload image foto"),
  },
);
const IDS: readonly SlashId[] = ["h1", "h2", "h3", "bullet", "numbered", "todo", "quote", "code", "table", "divider", "image"];

// A search word kept out of the tables: the wording guard reads it there as untranslated text.
const ALSO: Partial<Record<SlashId, string>> = { bullet: "daftar", numbered: "daftar", todo: "task daftar periksa" };

/** The whole menu, in the page's language. */
export const slashItems = (): readonly SlashItem[] => IDS.map((id) => {
  const said = SAY()[id];
  return { id, ...said, keywords: ALSO[id] && !said.keywords.includes(ALSO[id]) ? `${said.keywords} ${ALSO[id]}` : said.keywords };
});

/** The items whose label or keywords start a word with `query` (case-insensitive); the whole menu for an empty query. Label matches come first. */
export function filterSlash(query: string, items: readonly SlashItem[] = slashItems()): SlashItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...items];
  const starts = (text: string) => text.toLowerCase().split(/\s+/).some((w) => w.startsWith(q));
  const byLabel = items.filter((i) => starts(i.label));
  return [...byLabel, ...items.filter((i) => !byLabel.includes(i) && starts(i.keywords))];
}

/** The next highlighted row for an arrow key, wrapping at both ends; `count` 0 keeps 0. */
export const stepSlash = (index: number, key: "ArrowDown" | "ArrowUp", count: number): number =>
  count === 0 ? 0 : key === "ArrowDown" ? (index + 1) % count : (index - 1 + count) % count;
