/**
 * Bot kit catalogue: the 33 bot faces, their names and the colour palette. Self-contained apart from src/bots/bot.ids.ts
 * (ids, colours, ref parser), so scripts/bots.sync.ts copies the folder into agent-market (and src/bots/bot.ids.ts beside it); edit it here, never there.
 */
import { type BotColor, type BotId } from "../../bots/bot.ids.ts";

export * from "../../bots/bot.ids.ts";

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
  seo: d("box", "wink", "none", "pin", "lime"),
  toolsmith: d("box", "dots", "none", "wrench", "amber"),
  critic: d("box", "dash", "none", "glasses", "indigo"),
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
  steward: "Steward", releaser: "Releaser", tester: "Tester", debugger: "Debugger", seo: "SEO", toolsmith: "Toolsmith", critic: "Critic",
  sprout: "Sprout", blaze: "Blaze", nova: "Nova", bolt: "Bolt", radio: "Radio", king: "King", angel: "Angel", imp: "Imp",
  rookie: "Rookie", cozy: "Cozy", knight: "Knight", aviator: "Aviator", chef: "Chef", wizard: "Wizard", kitty: "Kitty",
  bunny: "Bunny", whirly: "Whirly", cyclops: "Cyclops", punk: "Punk", bow: "Bow",
};

/** Face of anything that is not one of the 33 (custom agents without a chosen face, unknown ids). */
export const DEFAULT_DESIGN: BotDesign = d("box", "pill", "none", "ball", "slate");
