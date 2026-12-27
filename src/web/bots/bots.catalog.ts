/**
 * Bot kit catalogue: the 33 faces, their names and own colours. Self-contained apart from src/bots/bot.ids.ts
 * (ids, colours, ref parser), so scripts/bots.sync.ts copies the folder into agent-market (and src/bots/bot.ids.ts beside it); edit it here, never there.
 */
import type { BotColor, BotId } from "../../bots/bot.ids.ts";

export * from "../../bots/bot.ids.ts";

/** The 13 preset roles, each with an emblem of its job (person.drawings.ts). */
export type PersonId = "manager" | "architect" | "researcher" | "coder" | "reviewer" | "writer" | "steward" | "releaser" | "tester" | "debugger" | "seo" | "toolsmith" | "critic";
/** The 20 other faces (person.drawings.extra.ts). */
export type ExtraId = Exclude<BotId, PersonId>;

const own = (color: BotColor) => ({ color });

/** Each face's own colour: the choice that gives a person the tile as drawn (and the logo robot its head). */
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
