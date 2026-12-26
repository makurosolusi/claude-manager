/**
 * Bot ids, colours and the `bot:<id>:<colour>` ref parser: pure data with no imports, so config validation (and with it
 * hooks and the status line) never loads the web kit. The kit (src/web/bots) re-exports it; scripts/bots.sync.ts copies
 * this folder next to the kit into agent-market, so the relative import from the kit works in both repos.
 */

/** Bot ids in gallery order: the 13 preset roles first (their look is the agent avatar's), then 20 more. */
export const BOT_IDS = [
  "manager", "architect", "researcher", "coder", "reviewer", "writer", "steward", "releaser", "tester", "debugger", "seo", "toolsmith", "critic",
  "sprout", "blaze", "nova", "bolt", "radio", "king", "angel", "imp", "rookie", "cozy",
  "knight", "aviator", "chef", "wizard", "kitty", "bunny", "whirly", "cyclops", "punk", "bow",
] as const;
export type BotId = (typeof BOT_IDS)[number];

/** Head colours; the same names as agent-market's contract ICON_COLORS. Tokens `--bot-<colour>` live in bots.css. */
export const BOT_COLORS = ["slate", "red", "orange", "amber", "lime", "green", "teal", "cyan", "blue", "indigo", "violet", "pink"] as const;
export type BotColor = (typeof BOT_COLORS)[number];

export const isBotId = (v: unknown): v is BotId => (BOT_IDS as readonly unknown[]).includes(v);
export const isBotColor = (v: unknown): v is BotColor => (BOT_COLORS as readonly unknown[]).includes(v);

/** `bot:<id>:<colour>`, the ref an agent stores as its icon. */
export const botRef = (id: BotId, color: BotColor): string => `bot:${id}:${color}`;

/** Parses `bot:<id>:<colour>` (or `<id>:<colour>`, the market's icon_ref); null unless both parts are known. */
export function parseBotRef(ref: unknown): { id: BotId; color: BotColor } | null {
  if (typeof ref !== "string") return null;
  const parts = ref.split(":");
  if (parts[0] === "bot") parts.shift();
  const [id, color, ...rest] = parts;
  return rest.length === 0 && isBotId(id) && isBotColor(color) ? { id, color } : null;
}
