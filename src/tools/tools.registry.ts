import type { ToolEntry } from "./tools.types.ts";
import { CLAUDE_WORDS } from "./tools.words.claude.ts";
import { CM_MORE_WORDS } from "./tools.words.cm.more.ts";
import { CM_WORDS } from "./tools.words.cm.ts";

export { EXTRA_BUILTINS } from "./tools.words.claude.ts";

/** Longest `does` sentence the page lays out. */
export const DOES_MAX = 140;

export const REGISTRY: ReadonlyMap<string, ToolEntry> = new Map([...CLAUDE_WORDS, ...CM_WORDS, ...CM_MORE_WORDS].map((e) => [e.name, e]));
