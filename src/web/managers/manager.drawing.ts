// The managers' portraits (T-1951, approved drawings): calm flat figures in business wear, no outline, no eyes or mouth, on a coloured circle.
// Pure markup from constants only: nothing a person typed or another computer sent ever enters these strings.
import type { BackId, ClothId, HairId, Look, ManStyle, ScarfStyle, SkinId, SuitId, Wear, WomanStyle } from "./manager.looks.ts";

export type ManagerState = "still" | "working" | "waiting" | "done" | "failed" | "asleep";

/** From this size the laptop and the raised hand are drawn. */
export const PROPS_FROM = 40;

const p = (d: string, fill: string, extra = "") => `<path d="${d}" fill="${fill}" ${extra}/>`;
const c = (x: number, y: number, r: number, fill: string, extra = "") => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" ${extra}/>`;
const line = (d: string, stroke: string, w: number, extra = "") => `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" ${extra}/>`;

/** [light side, shaded side] */
type Tones = readonly [string, string];
const SKIN: Record<SkinId, Tones> = { a: ["#f8cfae", "#ecb48f"], b: ["#eab58b", "#d99a6e"], c: ["#c98d62", "#b2764e"], d: ["#96613f", "#7d4d31"] };
const HAIR: Record<HairId, Tones> = { black: ["#2a2833", "#3a3846"], brown: ["#553628", "#6a4636"], grey: ["#8f96a3", "#a6adb9"] };
const BACK: Record<BackId, string> = { peach: "#f8cf9b", blue: "#8fc1dd", cream: "#f5e6d5", sage: "#b9dbc6", lilac: "#d5c9ee", rose: "#f3c6c6" };
/** [cloth, lapel, deep] */
type Three = readonly [string, string, string];
const SUIT: Record<SuitId, Three> = {
  navy: ["#253a5e", "#1b2c4a", "#142239"], charcoal: ["#3d4351", "#2e3340", "#22262f"], blue: ["#2d6c93", "#215575", "#19425c"],
  grey: ["#7d8592", "#686f7b", "#535964"], maroon: ["#7a2f40", "#612331", "#4b1a25"], green: ["#2f6357", "#234d43", "#1a3a33"], sand: ["#b8926a", "#9f7b55", "#826343"],
};
/** [cloth, fold, under-scarf] */
const SCARF: Record<ClothId, Three> = {
  cream: ["#f3e3cd", "#dfc8aa", "#c9ad8a"], rose: ["#e3a3a8", "#cd868d", "#b36c74"], navy: ["#34507c", "#283f64", "#1d304e"], sage: ["#9dbda6", "#82a58d", "#698c75"],
  maroon: ["#9a3d50", "#7f2e3f", "#66222f"], mustard: ["#dfa94a", "#c48f33", "#a57524"], lilac: ["#b7a3dc", "#9b86c5", "#816caa"], teal: ["#3f9196", "#30777b", "#235e62"],
  grey: ["#b4bac5", "#989fac", "#7f8693"], white: ["#fbfbfb", "#dfe3ea", "#c5cbd6"],
};

const FACE = "M47 44 C47 28 55 23 64 23 C73 23 81 28 81 44 C81 61 73 73 64 73 C55 73 47 61 47 44 Z";
const FACE_SHADE = "M64 23 C73 23 81 28 81 44 C81 61 73 73 64 73 C70 64 71 52 69 40 C68 33 66 28 64 23 Z";
const neck = ([, shade]: Tones) => p("M56 60 H72 V88 L64 98 L56 88 Z", shade);
const head = ([light, shade]: Tones) => c(46.5, 48, 4, light) + c(81.5, 48, 4, shade) + p(FACE, light) + p(FACE_SHADE, shade);

const SHOULDERS = "M16 130 C16 104 30 97 52 88 L64 98 L76 88 C98 97 112 104 112 130 Z";
const SPOTS: readonly (readonly [number, number])[] = [[34, 110], [48, 104], [48, 122], [80, 104], [94, 110], [80, 122], [24, 123], [104, 123], [36, 126], [92, 126]];

function body([cloth, lapel, deep]: Three, wear: Wear, tie: string): string {
  if (wear === "batik") {
    const leaf = ([x, y]: readonly [number, number]) => `<g transform="translate(${x} ${y}) rotate(45)"><path d="M0 -5.4 C3 -2.6 3 2.6 0 5.4 C-3 2.6 -3 -2.6 0 -5.4 Z M-5.4 0 C-2.6 -3 2.6 -3 5.4 0 C2.6 3 -2.6 3 -5.4 0 Z" fill="${tie}"/></g>`;
    return p(SHOULDERS, cloth) + SPOTS.map(leaf).join("") + p("M52 88 L45 92 L58 108 L64 98 Z", lapel) + p("M76 88 L83 92 L70 108 L64 98 Z", lapel) + line("M64 100 V130", deep, 2) + c(67.5, 113, 1.4, deep) + c(67.5, 122, 1.4, deep);
  }
  if (wear === "knit") return p(SHOULDERS, cloth) + p("M50 89 C53 101 75 101 78 89 L82 92 C78 108 50 108 46 92 Z", lapel) + p("M52 88 L64 100 L56 104 L48 91 Z", "#ffffff") + p("M76 88 L64 100 L72 104 L80 91 Z", "#e8ebf0");
  const shirt = p("M52 86 L64 97 L76 86 L82 92 L64 130 L46 92 Z", "#ffffff");
  const collar = wear === "blouse" ? "" : p("M53 86 L64 98 L57 106 L48 91 Z", "#eef1f6") + p("M75 86 L64 98 L71 106 L80 91 Z", "#dfe4ec");
  const knot = wear === "tie" ? p("M60.5 98 H67.5 L66 104 L69 122 L64 129 L59 122 L62 104 Z", tie)
    : wear === "bow" ? p("M64 101 L54 95.5 V107 Z M64 101 L74 95.5 V107 Z", tie) + c(64, 101, 2.6, tie) : "";
  return p(SHOULDERS, cloth) + shirt + collar + knot
    + p("M48 89.5 L39 94 L43 105 L39 109 L61 130 H64 L48 98 Z", lapel) + p("M80 89.5 L89 94 L85 105 L89 109 L67 130 H64 L80 98 Z", lapel)
    + line("M33 114 V130 M95 114 V130", deep, 1.6, 'opacity=".55"');
}

const manHair = (style: ManStyle, [h, hi]: Tones): string => ({
  side: p("M45 48 C40 26 52 18 67 19 C83 19 88 31 83 48 C82 41 80 37 77 34 C68 38 58 37 53 32 C50 37 47 41 45 48 Z", h) + p("M55 25 C62 21 73 21 79 28 C72 26 63 26 55 25 Z", hi),
  quiff: p("M45 47 C42 35 44 29 49 27 C49 17 62 12 74 15 C84 17 88 26 83 47 C82 40 80 36 77 33 C68 33 58 33 51 34 C48 37 46 41 45 47 Z", h) + p("M54 25 C59 18 69 16 77 21 C70 21 62 22 54 25 Z", hi),
  fade: p("M46 46 C44 27 53 20 64 20 C75 20 84 27 82 46 C81 38 78 33 74 31 C67 29 61 29 54 31 C50 33 47 38 46 46 Z", h),
  crop: p("M46 46 C43 24 54 19 65 19 C78 19 85 27 82 46 C81 41 80 38 78 36 L73 33 L68 36 L63 33 L58 36 L53 33 C49 36 47 40 46 46 Z", h),
  curly: [[50, 33, 7.5], [54, 25, 8], [64, 21, 8.5], [74, 25, 8], [79, 33, 7.5], [64, 28, 8]].map(([x, y, r]) => c(x!, y!, r!, h)).join("") + c(47, 41, 4, h) + c(81, 41, 4, h) + c(60, 20, 3, hi) + c(70, 21, 2.6, hi),
  wavy: p("M43 56 C38 34 45 18 64 18 C83 18 90 34 85 56 C82 50 82 42 78 36 C73 36 68 33 65 29 C61 35 53 37 50 37 C47 43 46 50 43 56 Z", h) + p("M66 22 C74 22 80 27 82 34 C76 30 70 27 66 22 Z", hi),
  peci: p("M46 46 C45 40 46 36 48 33 H80 C82 36 83 40 82 46 C81 41 79 38 77 37 H51 C49 38 47 41 46 46 Z", h) + p("M45 35 L48 16 C57 12.5 71 12.5 80 16 L83 35 C72 31.5 56 31.5 45 35 Z", "#23222c") + p("M64 13.4 C70 13.4 76 14.4 80 16 L83 35 C77 33 70 32.4 64 32.4 Z", "#34323f"),
}[style]);
const beard = ([h]: Tones) => p("M47 46 C47 63 55 75.5 64 75.5 C73 75.5 81 63 81 46 C79 55 75 58 70 57.5 C66 56 62 56 58 57.5 C53 58 49 55 47 46 Z", h);
const stubble = ([h]: Tones) => p("M48 52 C50 65 56 74 64 74 C72 74 78 65 80 52 C77 61 72 63 64 62 C56 63 51 61 48 52 Z", h, 'opacity=".28"');
const glasses = (col: string) => `<g fill="#ffffff" fill-opacity=".22" stroke="${col}" stroke-width="2"><rect x="49" y="42" width="13" height="10" rx="4"/><rect x="66" y="42" width="13" height="10" rx="4"/></g>${line("M62 46 H66", col, 2)}`;

const womanBack = (style: WomanStyle, [h]: Tones): string => ({
  long: p("M42 100 C36 76 36 18 64 18 C92 18 92 76 86 100 C78 104 50 104 42 100 Z", h),
  bob: p("M40 70 C36 34 44 18 64 18 C84 18 92 34 88 70 C82 77 46 77 40 70 Z", h),
  bun: c(64, 14, 9.5, h),
  tail: p("M78 26 C98 30 97 66 92 88 C84 80 84 60 78 44 Z", h),
}[style]);
const womanHair = (style: WomanStyle, [h, hi]: Tones): string => (style === "long" || style === "bob"
  ? p("M45 56 C40 28 50 19 64 19 C78 19 88 28 83 56 C82 46 79 39 73 33 C66 40 54 41 49 41 C47 45 46 50 45 56 Z", h) + p("M66 22 C75 23 80 29 82 37 C77 32 71 28 66 22 Z", hi)
  : p("M46 48 C42 26 52 19 64 19 C76 19 86 26 82 48 C80 39 74 32 64 31 C54 32 48 39 46 48 Z", h) + p("M54 25 C60 21 70 21 76 27 C69 25 61 25 54 25 Z", hi));

/** Hijab: its cloth stands over the head and the neck; the face is an oval opening with the under-scarf at its top. */
function hijab(style: ScarfStyle, [cl, fold, under]: Three, skin: Tones, pin: string, extra: string, clip: string): string {
  const dome = "M64 15 C44 15 38 30 39.5 48 C40.5 62 44 72 49 80 H79 C84 72 87.5 62 88.5 48 C90 30 84 15 64 15 Z";
  const open = `<clipPath id="${clip}"><path d="M64 28 C54 28 49 36 49 47 C49 60 56 71 64 71 C72 71 79 60 79 47 C79 36 74 28 64 28 Z"/></clipPath>`;
  const face = `${open}<g clip-path="url(#${clip})">${p(FACE, skin[0])}${p(FACE_SHADE, skin[1])}<path d="M46 26 H82 V37 C74 32.4 54 32.4 46 37 Z" fill="${under}"/></g>`;
  const top = p(dome, cl) + p("M64 15 C84 15 90 30 88.5 48 C87.5 62 84 72 79 80 H70 C80 68 83 54 82 44 C81 30 74 20 64 15 Z", fold);
  const hood = `<g class="mg-head">${top}${face}${extra}</g>`; // the cloth on neck and shoulders stays still
  if (style === "tucked") return p("M47 76 C46 84 46 88 49 91 L64 112 L79 91 C82 88 82 84 81 76 Z", cl) + p("M52 80 C60 88 72 90 80 84 L79 91 L64 112 Z", fold) + hood;
  if (style === "drape") return p("M46 74 C36 84 26 92 24 100 C38 114 58 116 70 108 C84 112 98 108 104 100 C100 90 92 84 82 74 Z", cl) + p("M50 80 C62 96 84 104 104 100 C98 108 84 112 70 108 C60 102 53 92 50 80 Z", fold) + line("M44 84 C48 96 58 104 68 107", fold, 2.2) + hood + c(47, 84, 2.6, pin);
  if (style === "wrap") return p("M46 74 C38 82 32 90 32 97 C46 107 82 107 96 97 C96 90 90 82 82 74 Z", cl) + p("M46 80 C58 90 78 90 90 80 L96 97 C84 104 62 104 48 92 Z", fold) + p("M78 88 L92 92 L90 130 L74 130 Z", cl) + p("M84 90 L92 92 L90 130 H83 Z", fold) + hood;
  return p("M46 70 C30 84 20 104 20 130 H108 C108 104 98 84 82 70 Z", cl) + p("M80 72 C98 86 108 104 108 130 H78 C86 112 88 92 80 72 Z", fold) + line("M50 82 C46 98 46 114 50 130 M64 86 V130", fold, 2) + hood;
}

/** From 40 px up: a laptop while working, a raised hand while waiting for the owner. */
function props(state: ManagerState, skin: Tones, suit: Three): string {
  if (state === "working") return `<g>${p("M30 132 L34 104 C34.3 102 35.6 101 37.6 101 H90.4 C92.4 101 93.7 102 94 104 L98 132 Z", "#dfe5ee")}${p("M64 101 H90.4 C92.4 101 93.7 102 94 104 L98 132 H64 Z", "#c7d0de")}<circle class="mg-lamp" cx="64" cy="111" r="3.6" fill="#3b82f6"/></g>`;
  if (state === "waiting") return `<g class="mg-hand" stroke="#ffffff" stroke-width="3" stroke-linejoin="round" paint-order="stroke">${p("M92 134 L94 98 H114 L119 134 Z", suit[0])}${p("M94 101 V95 H114 V101 Z", "#ffffff")}${p("M97 96 V82 C94 78 91 74 92 72 C93.6 70 96 72 98 75 V60 C98 57 102 57 102 60 V56.6 C102 53.6 106 53.6 106 56.6 V58.6 C106 56 110 56 110 59 V64 C110 61.4 114 61.6 114 64.6 C114 73 114 79 111 85 V96 Z", skin[0])}${line("M102 60 V70 M106 58.6 V70 M110 64 V71", skin[1], 1.2)}</g>`;
  return "";
}
const RING: Partial<Record<ManagerState, string>> = { working: "#3b82f6", waiting: "#f5a524", done: "#22a565", failed: "#e5484d" };

/** The inside of a 128×128 svg. `uid` keeps the clip ids of two faces on one page apart. */
export function managerMarkup(look: Look, size: number, uid: string, state: ManagerState = "still"): string {
  const skin = SKIN[look.skin], hair = HAIR[look.hair ?? "black"], suit = SUIT[look.suit], specs = look.glasses ? glasses("#2a2833") : "";
  const turn = (x: string) => (x ? `<g class="mg-head">${x}</g>` : "");
  const figure = (look.woman ? turn(womanBack(look.woman, hair)) : "") + neck(skin) + body(suit, look.wear, look.tie) + (look.scarf
    ? hijab(look.scarf, SCARF[look.cloth!], skin, look.tie, specs, `f${uid}`)
    : turn(head(skin) + (look.beard === "full" ? beard(hair) : look.beard === "soft" ? stubble(hair) : "") + (look.woman ? womanHair(look.woman, hair) : manHair(look.man!, hair)) + specs));
  const art = figure + (size >= PROPS_FROM ? props(state, skin, suit) : "");
  const ring = RING[state] ? `<circle class="mg-ring" cx="64" cy="64" r="60.5" fill="none" stroke="${RING[state]}" stroke-width="7" ${state === "working" ? 'stroke-dasharray="95 285" stroke-linecap="round"' : ""}/>` : "";
  return `<clipPath id="o${uid}"><circle cx="64" cy="64" r="64"/></clipPath><g class="mg-all" ${ring ? 'transform="translate(64 64) scale(.84) translate(-64 -64)"' : ""} clip-path="url(#o${uid})"><rect width="128" height="128" fill="${BACK[look.back]}"/><g transform="translate(0 6)">${art}</g></g>${ring}`;
}

/** A still face as a document of its own, to draw into a picture. */
export const managerDocument = (look: Look, size: number): string => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="${size}" height="${size}">${managerMarkup(look, size, "n")}</svg>`;
