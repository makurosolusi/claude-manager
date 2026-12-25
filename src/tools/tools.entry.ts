import type { Reach, ToolEntry, ToolGroup } from "./tools.types.ts";

/** One registry row: name, group, reach, then the plain words in English and Indonesian. */
export const entryOf = (origin: ToolEntry["origin"], prefix: string) =>
  (name: string, group: ToolGroup, reach: Reach[], en: string, id: string): ToolEntry => ({ name: `${prefix}${name}`, origin, group, does: { en, id }, reach });
