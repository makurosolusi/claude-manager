/** The 20 other faces as people, as the owner approved them: change no shape, colour or move without asking him. */
import type { ExtraId } from "./bots.catalog.ts";
import type { Person } from "./person.drawings.ts";
import { bare, BODY, c, coat, e, g, HAIR, hairBob, hairFringe, hairLongBack, hairShort, hairSides, hand, line, m, p, PERSON_INK as INK, r, SKIN, star, type Svg } from "./person.pen.ts";

/** Tall hats and ears sit this much lower, or the tile would cut them. */
const DROP = 8;
/** The wizard's hat is taller still: at 8 its outline is cut in the list-size close-up, which starts at y 4. */
const WIZARD_DROP = 10;
const FLAME = "M0 -12 C8 -5 9 0 8 5 C7 10 4 12 0 12 C-4 12 -8 10 -8 4 C-8 0 -5 -1 -5 -5 C-2 -4 -1 -8 0 -12 Z";

/** A coat with its collar. */
const suit = (fill: string, collar = "#fff"): Svg => coat(fill) + p("M52 84 L64 98 L76 84 Z", collar);

/** They have no emblem, and the thing held on a big face is the sign, larger, between two hands: drawn once. */
const person = (who: Omit<Person, "tool">): Person => ({ ...who, tool: g("translate(64 112) scale(1.45)", who.sign) + hand(42, 118, who.skin) + hand(86, 118, who.skin) });

export const EXTRA_PEOPLE: Record<ExtraId, Person> = {
  sprout: person({
    tile: "#dcf59b", skin: SKIN.b, body: suit("#6ea820"), head: hairShort(HAIR.brown), drop: DROP,
    hat: line("M64 21 V10") + p("M64 12 C56 12 50 8 49 1 C58 0 64 4 64 12 Z", "#6ea820") + p("M64 12 C72 12 78 8 79 1 C70 0 64 4 64 12 Z", "#8fce35"),
    sign: m("sway", line("M0 11 V-2") + p("M0 1 C-9 1 -11 -5 -11 -10 C-3 -10 0 -6 0 1 Z", "#6ea820", 'stroke-width="2.8"') + p("M0 -1 C8 -1 11 -6 11 -11 C3 -11 0 -7 0 -1 Z", "#8fce35", 'stroke-width="2.8"')),
  }),
  blaze: person({
    tile: "#ffd3ac", skin: SKIN.a, body: suit("#e5484d", "#ffc53d"), head: hairSides(HAIR.ginger), drop: DROP,
    hat: p("M37 42 C32 26 42 21 42 10 C50 13 52 17 54 20 C56 10 62 6 66 1 C70 9 74 13 75 20 C78 17 81 14 86 12 C86 22 96 27 91 42 C84 34 44 34 37 42 Z", "#ff8a3c") + p("M52 36 C50 28 58 25 62 17 C70 24 77 28 76 36 C68 33 60 33 52 36 Z", "#ffc53d", 'stroke="none"'),
    sign: m("grow", p(FLAME, "#ff8a3c", 'stroke-width="3"') + p("M0 1 C4 4 4 9 0 9 C-4 9 -4 5 0 1 Z", "#ffe08a", 'stroke="none"')),
  }),
  nova: person({
    tile: "#c9ccff", skin: SKIN.c, back: hairLongBack(HAIR.plum), body: suit("#4f46e5"), head: hairFringe(HAIR.plum),
    hat: line("M40 33 C50 22 78 22 88 33", "#ffc53d", 4) + star(64, 20, 11, "#ffc53d", 2.6),
    sign: m("spin", star(0, 0, 12, "#ffc53d", 3)),
  }),
  bolt: person({
    tile: "#ffe89a", skin: SKIN.b, body: suit("#f59e0b", INK), head: hairSides(HAIR.black),
    hat: p("M38 41 C38 22 50 13 64 13 C78 13 90 22 90 41 Z", "#3a4256") + r(35, 36, 58, 8, 4, "#ffc53d") + p("M67 15 L56 28 H64 L60 36 L73 23 H65 Z", "#ffc53d", 'stroke-width="2.2"'),
    sign: m("blink", p("M3 -12 L-8 2 H-1 L-4 12 L8 -3 H1 Z", "#ffc53d", 'stroke-width="3"')),
  }),
  radio: person({
    tile: "#aeeaf5", skin: SKIN.d, body: suit("#0891b2"), head: hairShort(HAIR.black),
    hat: line("M38 48 C36 8 92 8 90 48", INK, 9) + line("M38 48 C36 8 92 8 90 48", "#22b8d4", 3.4) + r(30, 43, 13, 21, 6, "#22b8d4") + r(85, 43, 13, 21, 6, "#22b8d4") + line("M91 43 V24") + c(91, 21, 4, "#e5484d"),
    sign: p("M-4 12 L0 -2 L4 12 Z", "#22b8d4", 'stroke-width="2.6"') + c(0, -4, 3, "#e5484d", 'stroke-width="2.4"') + m("blink", line("M-6 -10 A8 8 0 0 0 -6 2 M6 -10 A8 8 0 0 1 6 2", INK, 2.6)) + m("blink", line("M-10 -13 A12 12 0 0 0 -10 5 M10 -13 A12 12 0 0 1 10 5", INK, 2.6), 0.3),
  }),
  king: person({
    tile: "#cdbcff", skin: SKIN.b,
    body: coat("#7a4cc2") + p("M40 86 C50 100 78 100 88 86 L80 82 H48 Z", "#fff"),
    head: hairSides(HAIR.brown) + p("M41 58 C42 82 86 82 87 58 C82 66 74 58 64 58 C54 58 46 66 41 58 Z", HAIR.brown) + r(57, 60, 14, 8, 4, SKIN.b, 'stroke="none"'),
    hat: p("M39 40 L35 14 L50 26 L64 7 L78 26 L93 14 L89 40 Z", "#ffc53d") + c(64, 30, 4, "#e5484d", 'stroke-width="2.4"') + c(49, 33, 2.6, "#5fb4ff", 'stroke-width="2.2"') + c(79, 33, 2.6, "#5fb4ff", 'stroke-width="2.2"'),
    sign: m("pop", p("M-9 8 L-11 -7 L-4 -1 L0 -10 L4 -1 L11 -7 L9 8 Z", "#ffc53d", 'stroke-width="3"')),
  }),
  angel: person({
    tile: "#b9d6ff", skin: SKIN.a,
    back: p("M30 104 C2 96 4 66 14 58 C22 70 30 76 40 82 Z M98 104 C126 96 124 66 114 58 C106 70 98 76 88 82 Z", "#fff") + hairBob(HAIR.blond),
    body: suit("#fff", "#b9d6ff"), head: hairFringe(HAIR.blond),
    hat: e(64, 11, 19, 5.5, "none", 'stroke-width="8"') + e(64, 11, 19, 5.5, "none", 'stroke="#ffc53d" stroke-width="3.6"'),
    sign: m("pop", p("M0 10 C-14 1 -11 -9 -5 -9 C-2 -9 0 -7 0 -4 C0 -7 2 -9 5 -9 C11 -9 14 1 0 10 Z", "#ff7ab8", 'stroke-width="3"')),
  }),
  imp: person({
    tile: "#ffc0ba", skin: SKIN.a, body: suit("#2b2a33", "#e5484d"), head: hairShort(HAIR.black),
    hat: p("M45 29 C34 26 32 14 36 6 C41 15 49 17 54 23 Z", "#e5484d") + p("M83 29 C94 26 96 14 92 6 C87 15 79 17 74 23 Z", "#e5484d"),
    sign: m("sway", line("M0 12 V-9 M-8 -9 V-4 C-8 2 8 2 8 -4 V-9", "#e5484d", 4) + line("M-3 -7 L0 -11 L3 -7", "#e5484d", 3)),
  }),
  rookie: person({
    tile: "#b6f0c8", skin: SKIN.c, body: suit("#16a34a"), head: hairSides(HAIR.brown),
    hat: p("M39 38 C39 20 50 13 64 13 C78 13 89 20 89 38 Z", "#22b35a") + p("M64 32 C80 30 96 33 101 40 C97 45 82 42 64 42 C52 42 42 42 39 40 V34 Z", "#178a43") + c(64, 13, 3.4, "#fff"),
    sign: m("shake", c(0, 0, 10.5, "#fff", 'stroke-width="3"') + line("M-7 -7 C-2 -3 -2 3 -7 7 M7 -7 C2 -3 2 3 7 7", "#e5484d", 2.6)),
  }),
  cozy: person({
    tile: "#ffc4de", skin: SKIN.a, back: hairLongBack(HAIR.ginger), drop: DROP,
    body: coat("#db2777") + r(42, 80, 44, 15, 7, "#ffe1ee") + r(74, 88, 13, 26, 4, "#ffe1ee"),
    head: hairFringe(HAIR.ginger),
    hat: p("M38 36 C38 18 50 12 64 12 C78 12 90 18 90 36 Z", "#ff7ab8") + r(34, 31, 60, 12, 6, "#ffe1ee") + c(64, 9, 7, "#ffe1ee"),
    sign: p("M-9 -3 H6 V6 Q6 11 1 11 H-4 Q-9 11 -9 6 Z", "#ff7ab8", 'stroke-width="2.8"') + line("M6 0 H9 Q12 3 9 6 H6", INK, 2.6) + m("rise", line("M-5 -7 V-11 M1 -7 V-11", INK, 2.4)),
  }),
  knight: person({
    tile: "#ccd4e0", skin: SKIN.b, drop: DROP,
    body: coat("#8c98ab") + p("M46 85 C52 98 76 98 82 85 Z", "#cfd6e2"), head: "",
    hat: p("M36 62 C32 26 44 13 64 13 C84 13 96 26 92 62 L84 66 V46 H44 V66 Z", "#cfd6e2") + r(42, 37, 44, 9, 3, "#9aa6b8") + p("M64 13 C62 4 74 -2 88 4 C84 8 86 12 80 13 C74 15 68 12 64 13 Z", "#e5484d"),
    sign: p("M-9 -10 H9 V1 C9 7 4 10 0 12 C-4 10 -9 7 -9 1 Z", "#5fb4ff", 'stroke-width="3"') + m("blink", line("M0 -6 V7 M-5 -1 H5", "#fff", 3.4)),
  }),
  aviator: person({
    tile: "#a9efe3", skin: SKIN.a, body: suit("#8f5f38", "#fff"), head: "",
    hat: p("M37 66 C31 30 44 14 64 14 C84 14 97 30 91 66 L84 64 C88 48 84 40 64 40 C44 40 40 48 44 64 Z", "#a87145") + line("M39 30 H89", INK, 6) + c(53, 30, 9, "#d6fff8") + c(75, 30, 9, "#d6fff8"),
    sign: m("fly", g("rotate(45)", p("M0 -12 C3 -9 3 -5 3 -3 L12 3 V6 L3 4 L2 9 L5 11 V13 H-5 V11 L-2 9 L-3 4 L-12 6 V3 L-3 -3 C-3 -5 -3 -9 0 -12 Z", "#14b8a6", 'stroke-width="2.6"'))),
  }),
  chef: person({
    tile: "#ffe1c4", skin: SKIN.b,
    body: coat("#fff") + line("M64 92 V134") + bare(c(55, 104, 2.4, INK) + c(55, 116, 2.4, INK) + c(73, 104, 2.4, INK) + c(73, 116, 2.4, INK)) + p("M50 84 L64 95 L78 84 L82 90 L64 102 L46 90 Z", "#e5484d"),
    head: hairSides(HAIR.black) + p("M53 62 C57 56 62 59 64 60 C66 59 71 56 75 62 C70 65 66 63 64 62 C62 63 58 65 53 62 Z", HAIR.black, 'stroke-width="1.6"'),
    hat: p("M43 40 V28 C30 27 32 10 46 12 C50 2 78 2 82 12 C96 10 98 27 85 28 V40 Z", "#fff") + line("M44 33 H84", INK, 2.6),
    sign: m("shake", p("M-10 -2 H10 V5 Q10 11 4 11 H-4 Q-10 11 -10 5 Z", "#8c98ab", 'stroke-width="2.8"') + line("M-13 -2 H13 M-3 -6 H3", INK, 3)),
  }),
  wizard: person({
    tile: "#cdbcff", skin: SKIN.a, body: suit("#5a3cb4", "#5a3cb4"), drop: WIZARD_DROP,
    head: hairSides(HAIR.grey) + p("M41 60 C40 94 58 104 64 108 C70 104 88 94 87 60 C80 66 74 57 64 57 C54 57 48 66 41 60 Z", "#e4e8f0") + r(57, 60, 14, 7, 3.5, SKIN.a, 'stroke="none"'),
    hat: p("M42 36 L62 -2 C70 3 74 2 80 8 L86 36 Z", "#5a3cb4") + e(64, 38, 34, 6.5, "#7a5bd6") + star(63, 21, 6, "#ffc53d", 1.8),
    sign: line("M-9 11 L3 -2", INK, 5) + line("M-9 11 L3 -2", "#c98a5b", 2) + m("pop", star(4, -4, 8.5, "#ffc53d", 2.6)),
  }),
  kitty: person({
    tile: "#ffe89a", skin: SKIN.b, back: hairBob(HAIR.black), body: suit("#ffb800"), head: hairFringe(HAIR.black),
    hat: p("M40 32 L38 7 L57 21 Z", HAIR.black) + p("M88 32 L90 7 L71 21 Z", HAIR.black) + p("M43 24 L42.500 14 L51 21 Z M85 24 L85.500 14 L77 21 Z", "#ff9fc4", 'stroke="none"') + line("M37 60 L46 61 M37 66 L46 64 M91 60 L82 61 M91 66 L82 64", INK, 2),
    sign: m("tap", e(0, 5, 7, 6, "#ff9fc4", 'stroke-width="2.6"') + c(-8, -3, 3, "#ff9fc4", 'stroke-width="2.4"') + c(-3, -8, 3, "#ff9fc4", 'stroke-width="2.4"') + c(3, -8, 3, "#ff9fc4", 'stroke-width="2.4"') + c(8, -3, 3, "#ff9fc4", 'stroke-width="2.4"')),
  }),
  bunny: person({
    tile: "#ffd6e8", skin: SKIN.a, back: hairLongBack(HAIR.blond), body: suit("#f472b6"), head: hairFringe(HAIR.blond), drop: DROP,
    hat: g("rotate(-10 52 14)", e(52, 13, 7.5, 16, "#fff") + e(52, 14, 3, 10, "#ff9fc4", 'stroke="none"')) + g("rotate(12 77 14)", e(77, 13, 7.5, 16, "#fff") + e(77, 14, 3, 10, "#ff9fc4", 'stroke="none"')) + line("M41 34 C50 25 78 25 87 34", "#fff", 4),
    sign: m("wiggle", g("rotate(35)", p("M-5 -5 C-5 -9 5 -9 5 -5 L1 12 H-1 Z", "#ff8a3c", 'stroke-width="2.8"') + line("M0 -8 V-13 M-1 -8 L-5 -12 M1 -8 L5 -12", "#22b35a", 2.8))),
  }),
  whirly: person({
    tile: "#dcf59b", skin: SKIN.c, body: suit("#4d7c0f", "#ffc53d"), head: hairSides(HAIR.black), drop: DROP,
    hat: p("M39 40 C39 22 50 16 64 16 C78 16 89 22 89 40 Z", "#5fb4ff") + p("M54 17.500 C50 24 49 32 49 40 H79 C79 32 78 24 74 17.500 Z", "#ffc53d") + line("M64 16 V8") + p("M64 8 C52 1 42 3 40 8 C44 12 54 12 64 8 C76 1 86 3 88 8 C84 12 74 12 64 8 Z", "#e5484d"),
    sign: m("spin", p("M0 0 C-5 -4 -5 -11 0 -13 C5 -11 5 -4 0 0 C4 -5 11 -5 13 0 C11 5 4 5 0 0 C5 4 5 11 0 13 C-5 11 -5 4 0 0 C-4 5 -11 5 -13 0 C-11 -5 -4 -5 0 0 Z", "#ffc53d", 'stroke-width="2.4"') + c(0, 0, 2.6, "#e5484d", 'stroke-width="2"')),
  }),
  cyclops: person({
    tile: "#c9ccff", skin: SKIN.d, body: suit("#3949c6", "#aeeaf5"), head: hairShort(HAIR.black),
    hat: r(37, 44, 54, 18, 9, "#22304f") + m("sweep", r(48, 49, 32, 8, 4, "#7de8ff", 'stroke="none"')),
    sign: p("M-12 0 C-6 -9 6 -9 12 0 C6 9 -6 9 -12 0 Z", "#fff", 'stroke-width="2.8"') + m("look", c(0, 0, 4.6, "#22b8d4", 'stroke-width="2.6"')),
  }),
  punk: person({
    tile: "#ffc0ba", skin: SKIN.b, body: suit("#7d8fb3", "#ff4d94") + line("M34 104 L42 112 M94 104 L86 112", "#cfd6e2", 3), head: hairSides("#8a6a5a"), drop: DROP,
    hat: p("M52 36 L46 16 L56 20 L56 2 L65 13 L73 1 L74 19 L84 14 L77 36 C70 31 60 31 52 36 Z", "#ff4d94"),
    sign: m("shake", line("M-4 8 V-8 L8 -11 V5", INK, 3.4) + c(-7, 8, 4, "#ff4d94", 'stroke-width="2.6"') + c(5, 5, 4, "#ff4d94", 'stroke-width="2.6"')),
  }),
  bow: person({
    tile: "#b9d6ff", skin: SKIN.c, back: hairBob(HAIR.brown), body: suit("#2563eb"), head: hairFringe(HAIR.brown),
    hat: p("M64 18 C56 6 44 5 41 10 V26 C44 31 56 30 64 18 Z", "#ff5c7a") + p("M64 18 C72 6 84 5 87 10 V26 C84 31 72 30 64 18 Z", "#ff5c7a") + c(64, 18, 5.5, "#ffd0d9"),
    sign: m("sway", p("M0 0 C-5 -8 -11 -8 -12 -5 V5 C-11 8 -5 8 0 0 C5 -8 11 -8 12 -5 V5 C11 8 5 8 0 0 Z", "#ff5c7a", 'stroke-width="2.8"') + c(0, 0, 3.4, "#ffd0d9", 'stroke-width="2.4"')),
  }),
};
