/** The 14 people as the owner approved them (docs/plans/people-faces.md): shapes, colours and delays are his choice, so change none without asking him. */
import type { PersonId } from "./bots.catalog.ts";
import { bare, c, draw, e, g, HAIR, hand, line, m, p, PERSON_INK as INK, r, SKIN, star, type Svg } from "./person.pen.ts";

export interface Person {
  /** Background colour. */
  tile: string;
  skin: string;
  /** Behind the body: long hair, a bun. */
  back?: Svg;
  body: Svg;
  /** Hair, glasses, beard. */
  head: Svg;
  hat?: Svg;
  /** In the hands, from 40 px. */
  tool: Svg;
  /** Top right corner, from 40 px. */
  emblem?: Svg;
  /** One bold job sign around 0,0 on a white disc, 24 to 39 px. */
  sign: Svg;
}

const coat = (fill: string) => p("M22 134 V112 C22 95 34 87 50 84 H78 C94 87 106 95 106 112 V134 Z", fill);
const hairShort = (f: string) => p("M39 50 C34 27 48 19 66 20 C86 20 94 33 89 50 C87 43 84 39 80 36 C70 41 57 41 49 35 C44 39 41 44 39 50 Z", f);
const hairFringe = (f: string) => p("M39 50 C37 30 49 21 64 21 C79 21 91 30 89 50 C86 40 78 36 70 33 C62 40 48 40 39 50 Z", f);
const hairLongBack = (f: string) => p("M34 90 C29 62 31 19 64 19 C97 19 99 62 94 90 Z", f);
const hairBob = (f: string) => p("M33 74 C29 40 36 19 64 19 C92 19 99 40 95 74 Q86 80 80 72 H48 Q42 80 33 74 Z", f);
/** Bars turned around 0,0: the teeth of a gear. */
const teeth = (bar: (turned: string) => Svg) => [0, 45, 90, 135].map((a) => bar(`transform="rotate(${a})"`)).join("");

export const PEOPLE: Record<PersonId | "default", Person> = {
  manager: {
    tile: "#cdbcff", skin: SKIN.b,
    body: coat("#5a3cb4") + p("M52 84 L64 104 L76 84 Z", "#fff") + p("M61 92 H67 L69 98 L66 118 H62 L59 98 Z", "#ffc53d") + line("M52 84 L46 98 L58 112") + line("M76 84 L82 98 L70 112"),
    head: hairShort(HAIR.black),
    tool: g("rotate(-8 34 108)", r(14, 88, 34, 42, 5, "#e8a75c") + r(19, 95, 24, 32, 2, "#fff") + r(25, 84, 12, 8, 3, "#c9d1de") + draw("M23 103 l3 3 5 -5", "#1fa35b", 3) + draw("M23 114 l3 3 5 -5", "#1fa35b", 3, 0.5) + line("M35 104 h5 M35 115 h5", INK, 2.4)) + hand(49, 114, SKIN.b),
    emblem: line("M107 24 V33 M95 40 V33 H119 V40") + m("pop", c(107, 19, 6, "#ffc53d")) + m("pop", c(95, 44, 5, "#fff"), 0.3) + m("pop", c(119, 44, 5, "#fff"), 0.6),
    sign: line("M0 -4 V1 M-7 5 V1 H7 V5", INK, 3.2) + m("pop", c(0, -7, 4.4, "#ffc53d", 'stroke-width="3"')) + m("pop", c(-7, 7, 3.8, "#8f6bff", 'stroke-width="3"'), 0.3) + m("pop", c(7, 7, 3.8, "#8f6bff", 'stroke-width="3"'), 0.6),
  },
  architect: {
    tile: "#b9d6ff", skin: SKIN.a,
    body: coat("#ff9d3c") + p("M50 84 L56 134 H72 L78 84 L64 96 Z", "#3f7ef0") + line("M34 112 H54 M74 112 H94", "#fff2a8", 5),
    head: p("M39 54 V44 H89 V54 C86 46 82 45 64 45 C46 45 42 46 39 54 Z", HAIR.brown),
    hat: p("M38 41 C38 22 50 13 64 13 C78 13 90 22 90 41 Z", "#ffd23f") + p("M58 13 H70 V32 Q64 35 58 32 Z", "#ffe58a") + r(32, 38, 64, 8, 4, "#ffd23f"),
    tool: g("rotate(6 88 108)", r(66, 90, 48, 36, 3, "#2f6fe4") + draw("M74 118 V106 L86 97 L98 106 V118 Z", "#fff", 2.6) + draw("M83 118 V110 H89 V118", "#fff", 2.6, 0.4) + line("M104 98 V120", "#bfe0ff", 2.4)) + hand(66, 112, SKIN.a),
    emblem: m("sway", p("M94 40 L120 40 L120 12 Z M108 33 H113 V27 Z", "#fff", 'fill-rule="evenodd"')),
    sign: m("sway", p("M-9 8 H9 V-9 Z", "#3f7ef0")),
  },
  researcher: {
    tile: "#aeeaf5", skin: SKIN.a,
    back: c(64, 16, 10, HAIR.ginger),
    body: coat("#12a5c4") + p("M52 84 L64 102 L76 84 Z", "#fff") + line("M64 102 V134"),
    head: hairFringe(HAIR.ginger) + c(54, 53, 9, "#ffffff66") + c(74, 53, 9, "#ffffff66"),
    tool: p("M64 104 C54 96 40 96 28 99 V127 C40 124 54 124 64 131 C74 124 88 124 100 127 V99 C88 96 74 96 64 104 Z", "#fff") + line("M64 104 V131") + draw("M36 107 C43 106 49 107 55 110", "#12a5c4", 2.6) + draw("M36 115 C43 114 49 115 55 118", "#12a5c4", 2.6, 0.3) + draw("M73 110 C79 107 85 106 92 107", "#12a5c4", 2.6, 0.6) + draw("M73 118 C79 115 85 114 92 115", "#12a5c4", 2.6, 0.9) + hand(27, 116, SKIN.a) + hand(101, 116, SKIN.a),
    emblem: m("sweep", line("M112 34 L120 42", INK, 8) + c(105, 26, 11, "#eafcff") + line("M99 26 a6 6 0 0 1 6 -6", "#5fb4ff", 3)),
    sign: m("sweep", c(-2, -2, 6.5, "#aeeaf5", 'stroke-width="4"') + line("M3.5 3.5 L9.5 9.5", INK, 5)),
  },
  coder: {
    tile: "#b6f0c8", skin: SKIN.c,
    body: coat("#22b35a") + p("M46 86 C50 100 78 100 82 86 L76 80 H52 Z", "#178a43"),
    head: hairShort(HAIR.black),
    hat: line("M38 48 C36 6 92 6 90 48", INK, 9) + line("M38 48 C36 6 92 6 90 48", "#ffd23f", 3.4) + r(30, 44, 13, 21, 6, "#ffd23f") + r(85, 44, 13, 21, 6, "#ffd23f"),
    tool: r(30, 94, 68, 40, 5, "#3a4256") + draw("M52 106 L43 114 L52 122", "#7dffab", 4) + draw("M67 104 L61 124", "#7dffab", 4, 0.25) + draw("M76 106 L85 114 L76 122", "#7dffab", 4, 0.5) + m("tap", hand(28, 122, SKIN.c)) + m("tap", hand(100, 122, SKIN.c), 0.2),
    emblem: m("blink", line("M102 14 C96 14 101 26 94 27 C101 28 96 40 102 40", INK, 3.4)) + m("blink", line("M112 14 C118 14 113 26 120 27 C113 28 118 40 112 40", INK, 3.4), 0.5),
    sign: m("blink", line("M-4 -7 L-10.5 0 L-4 7", "#178a43", 4.8)) + m("blink", line("M4 -7 L10.5 0 L4 7", "#178a43", 4.8), 0.5),
  },
  reviewer: {
    tile: "#ffd3ac", skin: SKIN.b,
    body: coat("#3d5a94") + p("M52 84 L64 98 L76 84 Z", "#fff") + p("M61 92 H67 L68 114 L64 119 L60 114 Z", INK),
    head: p("M39 54 V42 H89 V54 C87 47 84 45 64 45 C44 45 41 47 39 54 Z", HAIR.black),
    hat: p("M34 30 C34 16 48 11 64 11 C80 11 94 16 94 30 L88 38 H40 Z", "#4f73b8") + p("M40 36 H88 V43 H40 Z", INK) + p("M42 43 H86 C84 50 44 50 42 43 Z", INK) + c(64, 26, 6.5, "#ffc53d"),
    tool: g("rotate(8 92 108)", r(72, 88, 34, 42, 4, "#fff") + draw("M78 98 l3 3 5 -6", "#1fa35b", 3.2) + draw("M78 111 l3 3 5 -6", "#1fa35b", 3.2, 0.5) + line("M91 99 h9 M91 112 h9", INK, 2.6)) + hand(74, 116, SKIN.b),
    emblem: p("M107 11 L120 16 V27 C120 35 114 40 107 43 C100 40 94 35 94 27 V16 Z", "#ff8a3c") + draw("M101 27 l4 5 8 -9", "#fff", 3.6, 0.8),
    sign: p("M0 -12 L10 -8 V1 C10 7 5 11 0 13 C-5 11 -10 7 -10 1 V-8 Z", "#ff8a3c", 'stroke-width="3.2"') + draw("M-4.5 0 L-1 4 L5 -4", "#fff", 3.6),
  },
  writer: {
    tile: "#ffe89a", skin: SKIN.a,
    back: hairLongBack(HAIR.brown),
    body: coat("#f2f4f8") + line("M34 98 V134 M46 92 V134 M82 92 V134 M94 98 V134", "#a58ad8", 4) + p("M46 84 C52 94 76 94 82 84 L80 94 C72 100 56 100 48 94 Z", "#7a4cc2"),
    head: hairFringe(HAIR.brown),
    hat: p("M34 34 C30 18 50 10 70 12 C90 13 98 24 93 32 C82 26 56 28 34 34 Z", "#7a4cc2") + line("M66 12 V6"),
    tool: g("rotate(-6 36 112)", r(16, 94, 40, 38, 3, "#fff") + draw("M23 104 H48", "#8c94a6", 2.8) + draw("M23 112 H48", "#8c94a6", 2.8, 0.4) + draw("M23 120 H38", "#8c94a6", 2.8, 0.8)) + m("write", g("rotate(38 84 104)", r(78, 76, 12, 40, 1, "#ffb800") + r(78, 70, 12, 9, 3, "#ff8f9c") + p("M78 116 H90 L84 128 Z", "#ffe0bd") + p("M82 123.5 H86 L84 128 Z", INK)) + hand(88, 106, SKIN.a)),
    sign: m("write", g("rotate(45)", p("M-4 -12 H4 V6 L0 12 L-4 6 Z", "#ffb800", 'stroke-width="3.2"') + line("M-4 5 H4", INK, 2.6))),
  },
  steward: {
    tile: "#ffc4de", skin: SKIN.c,
    back: hairBob(HAIR.plum),
    body: coat("#e0357f") + p("M54 84 L64 92 L74 84 V92 L64 98 L54 92 Z", "#ffd23f"),
    head: hairFringe(HAIR.plum),
    hat: p("M46 28 L48 11 H80 L82 28 C72 33 56 33 46 28 Z", "#e0357f") + line("M47 22 C58 27 70 27 81 22", "#ffd23f", 4),
    tool: r(36, 95, 56, 40, 5, "#fff") + line("M47 106 H81 M47 121 H81", "#8c94a6", 5.5) + m("slide", c(74, 106, 6, "#e0357f")) + m("slideback", c(55, 121, 6, "#ffc53d"), 0.3) + hand(35, 117, SKIN.c) + hand(93, 117, SKIN.c),
    sign: line("M-10 -5 H10 M-10 6 H10", INK, 3.4) + m("slide", c(4, -5, 3.8, "#e0357f", 'stroke-width="3"')) + m("slideback", c(-4, 6, 3.8, "#ffc53d", 'stroke-width="3"')),
  },
  releaser: {
    tile: "#ffc0ba", skin: SKIN.b,
    body: coat("#e5484d") + p("M52 84 L64 95 L76 84 L80 88 L68 102 L64 97 L60 102 L48 88 Z", "#fff"),
    head: p("M39 54 V40 H89 V54 C87 47 84 45 64 45 C44 45 41 47 39 54 Z", HAIR.brown),
    hat: p("M39 38 C39 20 50 13 64 13 C78 13 89 20 89 38 Z", "#e5484d") + p("M36 37 C50 31 78 31 92 37 C97 41 95 46 89 44 C78 40 50 40 39 44 C33 46 31 41 36 37 Z", "#c53036") + c(64, 24, 5, "#fff"),
    tool: r(36, 94, 56, 40, 4, "#e0a566") + p("M57 94 H71 V108 L64 103 L57 108 Z", "#fff") + m("lift", line("M78 127 V116 M74 119 L78 115 L82 119", INK, 2.8)) + hand(34, 116, SKIN.b) + hand(94, 116, SKIN.b),
    emblem: m("fly", g("translate(-3 5) rotate(38 107 27) translate(16 4) scale(.85)", p("M107 8 C114 15 115 25 113 34 H101 C99 25 100 15 107 8 Z", "#fff") + c(107, 21, 3.4, "#5fb4ff") + p("M101 26 L95 35 L102 34 Z M113 26 L119 35 L112 34 Z", "#e5484d") + p("M103 35 H111 L107 45 Z", "#ffb800"))),
    sign: m("lift", line("M0 10 V-8 M-8 -1 L0 -9 L8 -1", "#e5484d", 5.5)),
  },
  tester: {
    tile: "#a9efe3", skin: SKIN.d,
    back: hairLongBack(HAIR.black),
    body: coat("#fff") + p("M50 84 L64 108 L78 84 Z", "#14b8a6") + line("M64 108 V134") + line("M30 112 H42", INK, 2.6),
    head: hairFringe(HAIR.black),
    hat: line("M38 38 H90", INK, 7) + r(43, 25, 42, 18, 9, "#14b8a6") + r(48, 29, 32, 10, 5, "#d6fff8", 'stroke-width="2.4"'),
    tool: m("shake", p("M88 82 V98 L74 126 Q73 131 79 131 H107 Q113 131 112 126 L98 98 V82 Z", "#eafffb") + p("M81.5 112 L74 126 Q73 131 79 131 H107 Q113 131 112 126 L104.5 112 Q98 108 93 112 T81.5 112 Z", "#ff7ab8") + line("M84 82 H102") + bare(c(90, 122, 3, "#fff") + c(100, 118, 2.2, "#fff")) + hand(76, 112, SKIN.d)),
    emblem: m("rise", c(107, 20, 6, "#ff7ab8")) + m("rise", c(118, 32, 4, "#fff"), 0.5) + m("rise", c(98, 35, 4.5, "#fff"), 1),
    sign: m("shake", p("M-4 -11 V-3 L-10 8 Q-10 11 -7 11 H7 Q10 11 10 8 L4 -3 V-11 Z", "#ff7ab8", 'stroke-width="3.4"') + line("M-6 -11 H6", INK, 3.4)),
  },
  debugger: {
    tile: "#93a1ff", skin: SKIN.b,
    body: coat("#b98a55") + p("M50 84 L64 104 L78 84 L90 90 L74 114 L64 106 L54 114 L38 90 Z", "#d7a86e") + line("M64 106 V134"),
    head: p("M39 56 V42 H89 V56 C87 48 84 46 64 46 C44 46 41 48 39 56 Z", HAIR.black),
    hat: p("M39 38 C39 20 50 13 64 13 C78 13 89 20 89 38 Z", "#c89a63") + line("M52 17 V36 M76 17 V36 M41 27 H87", "#8f6a3a", 2.6) + p("M39 36 C50 31 78 31 89 36 L95 45 C80 38 48 38 33 45 Z", "#a87b45") + c(64, 12, 3.6, "#a87b45"),
    tool: g("translate(2 -6)", m("sweep", line("M76 118 L62 132", INK, 11) + line("M76 118 L62 132", "#5a63f2", 5) + c(92, 102, 20, "#eef1ff") + m("wiggle", line("M84 96 L79 92 M83 103 H77 M84 110 L80 114 M100 96 L105 92 M101 103 H107 M100 110 L104 114", INK, 2.6) + e(92, 105, 7.5, 9, "#e5484d") + line("M92 97 V114", INK, 2.4) + c(92, 94, 4.5, INK)) + hand(66, 126, SKIN.b))),
    sign: m("wiggle", line("M-11 -6 L-5 -2 M-11 3 H-5 M-9 11 L-4 7 M11 -6 L5 -2 M11 3 H5 M9 11 L4 7", INK, 3) + e(0, 2, 6, 8, "#e5484d", 'stroke-width="3"') + c(0, -8, 3.4, INK, 'stroke="none"')),
  },
  seo: {
    tile: "#dcf59b", skin: SKIN.a,
    back: p("M40 30 C20 24 16 48 28 66 C30 54 34 46 42 44 Z", HAIR.ginger),
    body: coat("#6ea820") + p("M52 84 L64 100 L76 84 Z", "#fff"),
    head: hairFringe(HAIR.ginger),
    tool: r(22, 98, 84, 24, 12, "#fff") + c(37, 109, 5.5, "none") + line("M41 113 L46 118") + draw("M54 110 H88", "#8c94a6", 4) + hand(26, 122, SKIN.a) + hand(102, 122, SKIN.a),
    emblem: m("grow", r(92, 30, 8, 14, 2, "#fff")) + m("grow", r(102, 21, 8, 23, 2, "#ffc53d"), 0.2) + m("grow", r(112, 12, 8, 32, 2, "#ff8a3c"), 0.4),
    sign: m("grow", r(-11, 1, 6, 9, 1, "#6ea820", 'stroke-width="2.6"')) + m("grow", r(-3, -5, 6, 15, 1, "#ffc53d", 'stroke-width="2.6"'), 0.2) + m("grow", r(5, -11, 6, 21, 1, "#ff8a3c", 'stroke-width="2.6"'), 0.4),
  },
  toolsmith: {
    tile: "#f0cfa3", skin: SKIN.c,
    body: coat("#f7f2ea") + p("M42 134 V104 H86 V134 Z", "#3f74c9") + line("M46 86 V104 M82 86 V104", INK, 9) + line("M46 86 V104 M82 86 V104", "#3f74c9", 4) + r(55, 112, 18, 13, 3, "#6b9bea"),
    head: p("M39 54 V42 H89 V54 C87 47 84 45 64 45 C44 45 41 47 39 54 Z", HAIR.black) + p("M41 58 C42 82 86 82 87 58 C82 66 74 58 64 58 C54 58 46 66 41 58 Z", HAIR.black) + r(57, 60, 14, 8, 4, SKIN.c, 'stroke="none"'),
    hat: p("M38 42 C36 22 50 14 64 14 C78 14 92 22 90 42 C76 35 52 35 38 42 Z", "#12a594") + p("M89 38 L103 33 L99 42 L105 50 L88 44 Z", "#12a594") + bare(c(52, 27, 2.4, "#fff") + c(64, 22, 2.4, "#fff") + c(76, 27, 2.4, "#fff") + c(64, 31, 2.4, "#fff")),
    tool: m("turn", g("rotate(-22 28 104)", p("M23 98 V132 H33 V98 C40 95 42 85 37 78 V89 L28 93 L19 89 V78 C14 85 16 95 23 98 Z", "#cfd6e2")) + hand(33, 118, SKIN.c)),
    emblem: g("translate(107 27)", m("spin", teeth((turned) => r(-3.5, -15, 7, 30, 2, "#ffc53d", turned)) + c(0, 0, 10.5, "#ffc53d", 'stroke="none"') + c(0, 0, 4.5, "#f0cfa3"))),
    sign: m("spin", teeth((turned) => r(-2.6, -12, 5.2, 24, 1, INK, `stroke="none" ${turned}`)) + c(0, 0, 7, "#ffc53d", 'stroke-width="3"') + c(0, 0, 2, INK, 'stroke="none"')),
  },
  critic: {
    tile: "#aeb7cb", skin: SKIN.a,
    back: hairBob(HAIR.grey),
    body: coat("#33405f") + p("M50 84 L64 110 L78 84 Z", "#fff") + p("M64 92 L52 86 V99 Z M64 92 L76 86 V99 Z", "#e5484d") + c(64, 92, 3, "#e5484d"),
    head: hairFringe(HAIR.grey) + p("M43 46 H61 V54 C61 61 47 62 43 52 Z", "#ffffff88") + p("M67 46 H85 V52 C81 62 67 61 67 54 Z", "#ffffff88") + line("M61 49 H67"),
    tool: g("rotate(5 88 108)", r(62, 92, 50, 36, 4, "#fff") + m("pop", star(75, 104, 6.5, "#ffc53d")) + m("pop", star(87.5, 104, 6.5, "#ffc53d"), 0.3) + m("pop", star(100, 104, 6.5, "#d5dae6"), 0.6) + line("M71 118 H103", "#8c94a6", 3)) + hand(64, 116, SKIN.a),
    emblem: m("pop", star(107, 27, 14, "#ffc53d", 3.4), 0.9),
    sign: m("pop", star(0, 0.5, 12, "#ffc53d", 3.2)),
  },
  /** An agent he made himself; its letter is drawn over `tool` (a badge) or in place of the sign. */
  default: {
    tile: "#f1ede2", skin: SKIN.c,
    body: coat("#5f7fb5"),
    head: hairShort(HAIR.brown),
    tool: line("M50 85 L64 106 L78 85", "#fff", 3.4) + r(51, 104, 26, 24, 4, "#fff"),
    sign: "",
  },
};
