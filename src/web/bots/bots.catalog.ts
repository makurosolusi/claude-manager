/**
 * Bot kit catalogue: the 33 faces, their names, own colours and the robots' looks. Self-contained apart from src/bots/bot.ids.ts
 * (ids, colours, ref parser), so scripts/bots.sync.ts copies the folder into agent-market (and src/bots/bot.ids.ts beside it); edit it here, never there.
 */
import type { BotColor, BotId } from "../../bots/bot.ids.ts";

export * from "../../bots/bot.ids.ts";

/** The 13 preset roles: drawn as people (person.drawings.ts). */
export type PersonId = "manager" | "architect" | "researcher" | "coder" | "reviewer" | "writer" | "steward" | "releaser" | "tester" | "debugger" | "seo" | "toolsmith" | "critic";
/** Drawn as robots: the 20 other faces, and the manager's robot, which is the product's logo. */
export type RobotId = Exclude<BotId, PersonId> | "manager";

/** Head outline: `box` is the classic rounded square, `square` sharper, `round` a capsule. */
export type BotHead = "box" | "square" | "round";
export type BotMouth = "none" | "grille" | "smile" | "teeth" | "o";
export type BotEyes = "round" | "happy" | "sleepy" | "tall" | "dots" | "angry" | "star" | "visor" | "wave" | "wink" | "dash" | "cyclops" | "x" | "heart";
export interface RobotLook { head: BotHead; eyes: BotEyes; mouth: BotMouth; accessory: string }

const d = (head: BotHead, eyes: BotEyes, mouth: BotMouth, accessory: string): RobotLook => ({ head, eyes, mouth, accessory });

/** What makes each robot recognisable without its colour: head, eyes, mouth and accessory. */
export const ROBOT_LOOK: Record<RobotId, RobotLook> = {
  manager: d("box", "round", "none", "headset"),
  sprout: d("round", "dots", "smile", "leaf"),
  blaze: d("square", "angry", "teeth", "flame"),
  nova: d("box", "star", "o", "star"),
  bolt: d("square", "visor", "grille", "bolt"),
  radio: d("box", "wave", "grille", "waves"),
  king: d("round", "happy", "smile", "crown"),
  angel: d("round", "sleepy", "o", "halo"),
  imp: d("square", "angry", "smile", "horns"),
  rookie: d("box", "wink", "smile", "cap"),
  cozy: d("round", "dash", "smile", "beanie"),
  knight: d("square", "visor", "none", "plume"),
  aviator: d("box", "round", "grille", "aviator"),
  chef: d("round", "dots", "o", "toque"),
  wizard: d("box", "star", "none", "wizard-hat"),
  kitty: d("round", "tall", "o", "cat-ears"),
  bunny: d("round", "heart", "teeth", "bunny-ears"),
  whirly: d("box", "x", "smile", "propeller"),
  cyclops: d("square", "cyclops", "grille", "antennae"),
  punk: d("square", "x", "teeth", "mohawk"),
  bow: d("round", "wink", "o", "bow"),
};

const own = (color: BotColor) => ({ color });

/** Each face's own colour: a robot's head, or the choice that gives a person the tile as drawn. */
export const BOT_DESIGN: Record<BotId, { color: BotColor }> = {
  manager: own("violet"), architect: own("blue"), researcher: own("cyan"), coder: own("green"), reviewer: own("orange"), writer: own("amber"),
  steward: own("pink"), releaser: own("red"), tester: own("teal"), debugger: own("indigo"), seo: own("lime"), toolsmith: own("amber"), critic: own("indigo"),
  sprout: own("lime"), blaze: own("orange"), nova: own("indigo"), bolt: own("amber"), radio: own("cyan"), king: own("violet"), angel: own("blue"), imp: own("red"),
  rookie: own("green"), cozy: own("pink"), knight: own("slate"), aviator: own("teal"), chef: own("slate"), wizard: own("violet"), kitty: own("amber"),
  bunny: own("pink"), whirly: own("lime"), cyclops: own("indigo"), punk: own("red"), bow: own("blue"),
};

/** Display name of each bot. */
export const BOT_LABEL: Record<BotId, string> = {
  manager: "Manager", architect: "Architect", researcher: "Researcher", coder: "Coder", reviewer: "Reviewer", writer: "Writer",
  steward: "Steward", releaser: "Releaser", tester: "Tester", debugger: "Debugger", seo: "SEO", toolsmith: "Toolsmith", critic: "Critic",
  sprout: "Sprout", blaze: "Blaze", nova: "Nova", bolt: "Bolt", radio: "Radio", king: "King", angel: "Angel", imp: "Imp",
  rookie: "Rookie", cozy: "Cozy", knight: "Knight", aviator: "Aviator", chef: "Chef", wizard: "Wizard", kitty: "Kitty",
  bunny: "Bunny", whirly: "Whirly", cyclops: "Cyclops", punk: "Punk", bow: "Bow",
};
