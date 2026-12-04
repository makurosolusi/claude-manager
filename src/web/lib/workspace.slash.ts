import type { ChatMeta } from "./workspace.meta.ts";

// Pure rules of the composer's slash menu, kept apart from the components so they are testable without a DOM.

export interface SlashItem { name: string; kind: "command" | "skill" }

/** Commands first, then skills, de-duplicated, without a leading slash. `/clear` is always there: it starts a new chat. */
export function slashItems(meta: Pick<ChatMeta, "slashCommands" | "skills">): SlashItem[] {
  const seen = new Set<string>();
  const out: SlashItem[] = [];
  const add = (raw: string, kind: SlashItem["kind"]) => {
    const name = raw.replace(/^\//, "");
    if (name && !seen.has(name)) { seen.add(name); out.push({ name, kind }); }
  };
  add("clear", "command");
  meta.slashCommands.forEach((n) => add(n, "command"));
  meta.skills.forEach((n) => add(n, "skill"));
  return out;
}

/** The text after the leading `/` while the box holds only a slash word (no space yet); null when the menu should be closed. */
export const slashQuery = (text: string): string | null => (/^\/[^\s/]*$/.test(text) ? text.slice(1).toLowerCase() : null);

/** Items matching `query`: names starting with it first, then names containing it. */
export function filterSlash(items: readonly SlashItem[], query: string): SlashItem[] {
  const starts = items.filter((i) => i.name.toLowerCase().startsWith(query));
  return [...starts, ...items.filter((i) => !starts.includes(i) && i.name.toLowerCase().includes(query))];
}

/** The option the highlight moves to for an arrow key (wrapping at both ends); null for any other key. */
export function slashStep(key: string, active: number, count: number): number | null {
  if (count === 0 || (key !== "ArrowDown" && key !== "ArrowUp")) return null;
  return (active + (key === "ArrowDown" ? 1 : count - 1)) % count;
}
