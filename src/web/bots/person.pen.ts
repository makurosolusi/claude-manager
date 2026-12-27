/** Drawing helpers of the people faces: each returns SVG markup. Constants only go in; a name someone typed is drawn as React text (person.face.tsx). */
export const PERSON_INK = "#1f2433";
export const SKIN = { a: "#ffd9b8", b: "#f0b98a", c: "#c98a5b", d: "#8d5a3b" };
export const HAIR = { black: "#2b2a33", brown: "#6b4430", ginger: "#b9562b", grey: "#a9b0bd", plum: "#4a2c4f" };

/** SVG markup. */
export type Svg = string;

/** The movements of bots.css: `bot-m-<move>` runs `@keyframes bot-p-<move>`. */
export type Move =
  | "look" | "pop" | "tap" | "blink" | "sway" | "sweep" | "write" | "slide" | "slideback" | "lift" | "fly" | "shake"
  | "rise" | "wiggle" | "grow" | "spin" | "ring" | "turn" | "swing" | "dot";

const delay = (s: number): Svg => (s ? ` style="--d:${s}s"` : "");

export const p = (d: string, fill: string, extra = ""): Svg => `<path d="${d}" fill="${fill}" ${extra}/>`;
export const c = (x: number, y: number, r: number, fill: string, extra = ""): Svg => `<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}" ${extra}/>`;
export const r = (x: number, y: number, w: number, h: number, rx: number, fill: string, extra = ""): Svg => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" ${extra}/>`;
export const e = (x: number, y: number, rx: number, ry: number, fill: string, extra = ""): Svg => `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${fill}" ${extra}/>`;
export const line = (d: string, stroke = PERSON_INK, w = 3): Svg => `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="${w}"/>`;
export const g = (transform: string, s: Svg): Svg => `<g transform="${transform}">${s}</g>`;
/** Shapes without the outline every shape inherits. */
export const bare = (s: Svg): Svg => `<g stroke="none">${s}</g>`;

/** A part that moves while the agent works, `after` that many seconds. */
export const m = (move: Move, s: Svg, after = 0): Svg => `<g class="bot-m bot-m-${move}"${delay(after)}>${s}</g>`;
/** A line that draws itself while the agent works. */
export const draw = (d: string, stroke: string, w: number, after = 0): Svg => `<path class="bot-m bot-m-draw"${delay(after)} pathLength="1" d="${d}" fill="none" stroke="${stroke}" stroke-width="${w}"/>`;

export const hand = (x: number, y: number, skin: string): Svg => c(x, y, 7, skin);

export function star(x: number, y: number, size: number, fill: string, w = 2.2): Svg {
  const points = Array.from({ length: 10 }, (_, i) => {
    const angle = -Math.PI / 2 + (i * Math.PI) / 5, k = i % 2 ? size * 0.45 : size;
    return `${(x + k * Math.cos(angle)).toFixed(1)} ${(y + k * Math.sin(angle)).toFixed(1)}`;
  });
  return p(`M${points.join(" L")} Z`, fill, `stroke-width="${w}"`);
}
