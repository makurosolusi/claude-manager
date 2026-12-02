/**
 * Bot kit catalogue: the 30 bot faces, their names and the colour palette. Self-contained (no imports outside
 * src/web/bots) so the folder is copied verbatim into agent-market by scripts/bots.sync.ts; edit it here, never there.
 */

/** Bot ids in gallery order: the 10 preset roles first (their look is the agent avatar's), then 20 more. */
export const BOT_IDS = [
  "manager", "architect", "researcher", "coder", "reviewer", "writer", "steward", "releaser", "tester", "debugger",
  "sprout", "blaze", "nova", "bolt", "radio", "king", "angel", "imp", "rookie", "cozy",
  "knight", "aviator", "chef", "wizard", "kitty", "bunny", "whirly", "cyclops", "punk", "bow",
] as const;
export type BotId = (typeof BOT_IDS)[number];

/** Head colours; the same names as agent-market's contract ICON_COLORS. Tokens `--bot-<colour>` live in bots.css. */
export const BOT_COLORS = ["slate", "red", "orange", "amber", "lime", "green", "teal", "cyan", "blue", "indigo", "violet", "pink"] as const;
export type BotColor = (typeof BOT_COLORS)[number];

/** Head outline: `box` is the classic rounded square, `square` sharper, `round` a capsule. */
export type BotHead = "box" | "square" | "round";
export type BotMouth = "none" | "grille" | "smile" | "teeth" | "o";
export interface BotDesign { head: BotHead; eyes: string; mouth: BotMouth; accessory: string; color: BotColor }

const d = (head: BotHead, eyes: string, mouth: BotMouth, accessory: string, color: BotColor): BotDesign => ({ head, eyes, mouth, accessory, color });

/** What makes each bot recognisable without its colour: head, eyes, mouth and accessory. `color` is its default head colour. */
export const BOT_DESIGN: Record<BotId, BotDesign> = {
  manager: d("box", "round", "none", "headset", "violet"),
  architect: d("box", "square", "none", "hardhat", "blue"),
  researcher: d("box", "lens", "none", "dish", "cyan"),
  coder: d("box", "chevrons", "none", "headphones", "green"),
  reviewer: d("box", "brow", "none", "monocle", "orange"),
  writer: d("box", "happy", "none", "quill", "amber"),
  steward: d("box", "sleepy", "none", "key", "pink"),
  releaser: d("box", "tall", "none", "helmet", "red"),
  tester: d("box", "ring", "none", "goggles", "teal"),
  debugger: d("box", "squint", "none", "headlamp", "indigo"),
  sprout: d("round", "dots", "smile", "leaf", "lime"),
  blaze: d("square", "angry", "teeth", "flame", "orange"),
  nova: d("box", "star", "o", "star", "indigo"),
  bolt: d("square", "visor", "grille", "bolt", "amber"),
  radio: d("box", "wave", "grille", "waves", "cyan"),
  king: d("round", "happy", "smile", "crown", "violet"),
  angel: d("round", "sleepy", "o", "halo", "blue"),
  imp: d("square", "angry", "smile", "horns", "red"),
  rookie: d("box", "wink", "smile", "cap", "green"),
  cozy: d("round", "dash", "smile", "beanie", "pink"),
  knight: d("square", "visor", "none", "plume", "slate"),
  aviator: d("box", "round", "grille", "aviator", "teal"),
  chef: d("round", "dots", "o", "toque", "slate"),
  wizard: d("box", "star", "none", "wizard-hat", "violet"),
  kitty: d("round", "tall", "o", "cat-ears", "amber"),
  bunny: d("round", "heart", "teeth", "bunny-ears", "pink"),
  whirly: d("box", "x", "smile", "propeller", "lime"),
  cyclops: d("square", "cyclops", "grille", "antennae", "indigo"),
  punk: d("square", "x", "teeth", "mohawk", "red"),
  bow: d("round", "wink", "o", "bow", "blue"),
};

/** Display name of each bot. */
export const BOT_LABEL: Record<BotId, string> = {
  manager: "Manager", architect: "Architect", researcher: "Researcher", coder: "Coder", reviewer: "Reviewer", writer: "Writer",
  steward: "Steward", releaser: "Releaser", tester: "Tester", debugger: "Debugger",
  sprout: "Sprout", blaze: "Blaze", nova: "Nova", bolt: "Bolt", radio: "Radio", king: "King", angel: "Angel", imp: "Imp",
  rookie: "Rookie", cozy: "Cozy", knight: "Knight", aviator: "Aviator", chef: "Chef", wizard: "Wizard", kitty: "Kitty",
  bunny: "Bunny", whirly: "Whirly", cyclops: "Cyclops", punk: "Punk", bow: "Bow",
};

/** Face of anything that is not one of the 30 (custom agents without a chosen face, unknown ids). */
export const DEFAULT_DESIGN: BotDesign = d("box", "pill", "none", "ball", "slate");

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
