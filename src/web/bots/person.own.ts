/** Faces picked from a name's hash (the caller hashes; the name itself never gets here): the whole look of an agent without a trade,
 *  and another background for a trade's person, so it is not taken for the preset agent. */
import type { BotId } from "./bots.catalog.ts";
import { PEOPLE, type Person } from "./person.drawings.ts";
import { c, coat, HAIR, hairBob, hairFringe, hairLongBack, hairShort, line, SKIN, type Svg } from "./person.pen.ts";

/** Each skin with the hair colours that stand out on it. */
const SKINS: readonly (readonly [string, readonly string[]])[] = [
  [SKIN.a, [HAIR.black, HAIR.brown, HAIR.ginger, HAIR.plum]],
  [SKIN.b, [HAIR.black, HAIR.brown, HAIR.ginger, HAIR.plum]],
  [SKIN.c, [HAIR.black, HAIR.plum, HAIR.blond, HAIR.grey]],
  [SKIN.d, [HAIR.black, HAIR.blond, HAIR.grey]],
];
const CUTS: readonly ((hair: string) => { back?: Svg; head: Svg })[] = [
  (f) => ({ head: hairShort(f) }),
  (f) => ({ head: hairFringe(f) }),
  (f) => ({ back: hairBob(f), head: hairFringe(f) }),
  (f) => ({ back: hairLongBack(f), head: hairFringe(f) }),
];
/** Mid and dark: the white lapel shows on them and every background below is light. */
const SHIRTS = ["#5f7fb5", "#c2453f", "#2f8f63", "#7a4cc2", "#b5651d", "#2f4a6b", "#c23e7d", "#3a4256"];
const TILES = ["#f1ede2", "#cfe3ff", "#d3f2d8", "#ffe3c2", "#ffd6e4", "#e6dcff", "#fff0b3", "#c9eef0", "#e4efc4", "#e1e4ec"];
/** RGB distance under which two backgrounds pass for the same. */
const SAME_TILE = 60;
const GLASSES = c(55, 53, 8, "#ffffff66") + c(73, 53, 8, "#ffffff66") + line("M63 53 H65");

/** One of `list`, independent per `part`: the seed and the part are scrambled (murmur3's finalizer), so no two parts follow each other. */
function pick<T>(list: readonly T[], seed: number, part: number): T {
  let h = seed ^ Math.imul(part, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return list[((h ^ (h >>> 16)) >>> 0) % list.length]!;
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const apart = (a: string, b: string) => Math.hypot(...rgb(a).map((v, i) => v - rgb(b)[i]!));

/** The person of `id`; with a `seed`, the look that name gets. */
export function personOf(id: BotId | "default", seed?: number): Person {
  const who = PEOPLE[id];
  if (seed === undefined) return who;
  if (id !== "default") return { ...who, tile: pick(TILES.filter((t) => apart(t, who.tile) >= SAME_TILE), seed, 0) };
  const [skin, hairs] = pick(SKINS, seed, 1);
  const { back, head } = pick(CUTS, seed, 2)(pick(hairs, seed, 3));
  return { ...who, tile: pick(TILES, seed, 0), skin, back, body: coat(pick(SHIRTS, seed, 4)), head: head + pick(["", "", GLASSES], seed, 5) };
}
