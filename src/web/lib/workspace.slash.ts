import { aboutOf, isOwn } from "./workspace.commands.ts";
import type { ChatMeta } from "./workspace.meta.ts";

// Pure rules of the composer's slash menu, kept apart from the components so they are testable without a DOM.

export interface SlashItem {
  name: string;
  kind: "command" | "skill";
  /** The dashboard's own: picking it runs it. */
  own?: true;
  /** What it does, in a few words. */
  about?: string;
  /** What may follow the name ("[level]"). */
  takes?: string;
  /** It cannot run without what follows. */
  needs?: true;
  /** Other names that find it. */
  as?: readonly string[];
}

/** `own` (the dashboard's), then Claude's commands, then skills, de-duplicated, without a leading slash. `about`: descriptions read from the machine, by name. */
export function slashItems(meta: Pick<ChatMeta, "slashCommands" | "skills">, own: readonly SlashItem[], about: Readonly<Record<string, string>> = {}): SlashItem[] {
  const seen = new Set<string>();
  const out = [...own];
  const add = (raw: string, kind: SlashItem["kind"]) => {
    const name = raw.replace(/^\//, "");
    // One of ours that cannot be used here stays out: typing it answers for the dashboard, not for Claude.
    if (name && !seen.has(name) && !isOwn(name.toLowerCase())) { seen.add(name); out.push({ name, kind, about: aboutOf(name) ?? about[name] }); }
  };
  meta.slashCommands.forEach((n) => add(n, "command"));
  meta.skills.forEach((n) => add(n, "skill"));
  return out;
}

/** The text after the leading `/` while the box holds only a slash word (no space yet); null when the menu should be closed. */
export const slashQuery = (text: string): string | null => (/^\/[^\s/]*$/.test(text) ? text.slice(1).toLowerCase() : null);

const namesOf = (i: SlashItem): string[] => [i.name.toLowerCase(), ...(i.as ?? [])];
/** `query` is the whole name of `item`. */
export const isWhole = (item: SlashItem, query: string): boolean => namesOf(item).includes(query);

/** Items matching `query`: the one named so, then names starting with it, then names containing it. */
export function filterSlash(items: readonly SlashItem[], query: string): SlashItem[] {
  const rank = (i: SlashItem) => (isWhole(i, query) ? 0 : namesOf(i).some((n) => n.startsWith(query)) ? 1 : i.name.toLowerCase().includes(query) ? 2 : 3);
  return items.filter((i) => rank(i) < 3).sort((a, b) => rank(a) - rank(b));
}

/** The option the highlight moves to for an arrow key (wrapping at both ends); null for any other key. */
export function slashStep(key: string, active: number, count: number): number | null {
  if (count === 0 || (key !== "ArrowDown" && key !== "ArrowUp")) return null;
  return (active + (key === "ArrowDown" ? 1 : count - 1)) % count;
}
