import { createContext, useContext, useMemo } from "react";
import { BOT_DESIGN, BOT_LABEL, type BotId } from "./bots.catalog.ts";
import { faceName, type FaceProps, paletteFill } from "./bot.paint.tsx";
import type { Person } from "./person.drawings.ts";
import { personOf } from "./person.own.ts";
import { c, e, g, line, m, p, PERSON_INK as INK, r, type Svg } from "./person.pen.ts";

export type FaceState = "idle" | "working" | "waiting" | "done" | "trouble";
/** What the agent does now, and whether the host draws its own disc over the corner (then the person leaves the corner empty). Around a face; without it the person stands still. */
export const FaceStateContext = createContext<{ state: FaceState; covered: boolean; /** Paused or asleep: a manager's face lowers its head. */ rest?: boolean }>({ state: "idle", covered: false });

/** From this size the job sign is drawn; below it the hat and the colour tell the job. */
export const SIGN_FROM = 24;
/** From this size the body, the tool and the emblem are drawn. */
export const BODY_FROM = 40;
/** Share of the picked or own colour in the tile, so the dark outline stays readable on it. */
const TINT = 38;
const FONT = "ui-sans-serif, system-ui, sans-serif";

/** The sign in the corner when the state matters more than the job: disc colour and mark. */
const NEWS: Partial<Record<FaceState, readonly [string, Svg]>> = {
  waiting: ["#ffc53d", m("dot", line("M-5.5 -4.5 C-5.5 -12 6 -12 6 -4.5 C6 0 0 0 0 4", INK, 4.6) + c(0, 10.5, 2.8, INK, 'stroke="none"'))],
  done: ["#2fbf6b", line("M-7.5 0 L-2 6 L8 -6", "#fff", 5)],
  trouble: ["#e5484d", line("M0 -9 V2", "#fff", 5) + c(0, 9, 3, "#fff", 'stroke="none"')],
};

const EYES: Partial<Record<FaceState, Svg>> = { done: line("M51.5 54 Q55 49.5 58.5 54 M69.5 54 Q73 49.5 76.5 54", INK, 2.8) };
const OPEN_EYES = `<g stroke="none">${c(55, 53, 2.9, INK)}${c(73, 53, 2.9, INK)}</g>`;
const MOUTH: Partial<Record<FaceState, Svg>> = {
  trouble: line("M59 65 Q64 60 69 65", INK, 2.8),
  done: p("M57.5 60.5 H70.5 Q69 69 64 69 Q59 69 57.5 60.5 Z", "#fff", 'stroke-width="2.4"'),
};
const SMILE = line("M58.5 61.5 Q64 67 69.5 61.5", INK, 2.8);
const CHEEKS = `<g stroke="none">${e(48.5, 60, 4, 2.6, "#ff7f7f", 'opacity=".5"')}${e(79.5, 60, 4, 2.6, "#ff7f7f", 'opacity=".5"')}</g>`;

const nod = (s: Svg): Svg => `<g class="bot-hd">${s}</g>`;

function figure({ skin, back, body, head, hat = "" }: Person, state: FaceState): Svg {
  // data-eyes sits inside the glance, so a host can close the eyes (sleep, blink) without stopping it.
  const eyes = m("look", `<g data-eyes="">${EYES[state] ?? OPEN_EYES}</g>`);
  return (back ? nod(back) : "") + body + r(56, 70, 16, 18, 6, skin)
    + nod(c(39, 54, 5, skin) + c(89, 54, 5, skin) + e(64, 51, 25, 24.5, skin) + head + CHEEKS + eyes + (MOUTH[state] ?? SMILE) + hat);
}

const disc = (x: number, y: number, fill: string, mark: Svg, news: boolean): Svg =>
  g(`translate(${x} ${y})`, `<g${news ? ' class="bot-news"' : ""}>${c(0, 0, 18, fill, 'stroke-width="4"')}${mark}</g>`);
const RING = m("ring", c(0, 0, 18, "none", 'stroke="#2f7bff" stroke-width="6" stroke-dasharray="62 51"'));

/** Constant drawings only. The object is kept, or React would write the markup again on each render and restart its movement. */
function Drawn({ svg }: { svg: Svg }) {
  const inner = useMemo(() => ({ __html: svg }), [svg]);
  return svg ? <g dangerouslySetInnerHTML={inner} /> : null;
}

/** The agent's letter as React text: it comes from a name he typed, so it never enters a markup string. */
const Letter = ({ letter, x, y, size, weight }: { letter: string; x: number; y: number; size: number; weight: number }) =>
  letter ? <text x={x} y={y} textAnchor="middle" fontFamily={FONT} fontWeight={weight} fontSize={size} fill={INK} stroke="none">{letter}</text> : null;

/** One of the kit's faces as a person with its hat, tool and job sign; "default" is any other agent, with its letter. `seed`: see person.own.ts. */
export function PersonFace({ id, color, size = 32, title, decorative = false, letter = "", seed, ...svg }: FaceProps & { id: BotId | "default"; letter?: string; seed?: number }) {
  const { state, covered } = useContext(FaceStateContext);
  const who = personOf(id, seed);
  const own = id === "default" ? undefined : BOT_DESIGN[id].color;
  const tile = color === undefined || color === own ? who.tile : `color-mix(in srgb, ${paletteFill(color)} ${TINT}%, #fff)`;
  const small = size < BODY_FROM;
  // The manager has no hat, so its close-up sits lower.
  const [x, y, w, rx] = small ? [21, id === "manager" ? 18 : 4, 86, 22] : [0, 0, 128, 30];
  const news = NEWS[state];
  const signed = !news && (id === "default" ? letter !== "" || (state === "working" && size >= SIGN_FROM) : size >= SIGN_FROM);
  let corner = "";
  if (!covered && news) corner = small ? disc(x + 67, y + 67, ...news, true) : disc(106, 26, ...news, true);
  else if (!covered && small && signed) corner = disc(x + 67, y + 67, "#fff", who.sign + (state === "working" ? RING : ""), false);
  else if (!covered && !small) corner = who.emblem ?? "";
  const upright = <>
    <Drawn svg={figure(who, state)} />
    {!small && (id === "default"
      ? <g className="bot-m bot-m-swing"><Drawn svg={who.tool} /><Letter letter={letter} x={64} y={122} size={17} weight={800} /></g>
      : <Drawn svg={who.tool} />)}
  </>;
  return (
    <svg
      viewBox={`${x} ${y} ${w} ${w}`}
      width={size}
      height={size}
      data-bot={id}
      data-s={state}
      stroke={INK}
      strokeWidth={small ? 5 : 3.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...faceName(decorative, title ?? (id === "default" ? "Bot" : `${BOT_LABEL[id]} bot`))}
      {...svg}
    >
      <rect x={x} y={y} width={w} height={w} rx={rx} fill={tile} stroke="none" />
      {who.drop ? <g transform={`translate(0 ${who.drop})`}>{upright}</g> : upright}
      <Drawn svg={corner} />
      {id === "default" && small && signed && !covered && <g transform={`translate(${x + 67} ${y + 67})`}><g className="bot-m bot-m-swing"><Letter letter={letter} x={0} y={9} size={25} weight={900} /></g></g>}
      {/* Hidden Zz: the host page may show it (the dashboard does while the owner sleeps; sleep.theme.css). */}
      {size >= SIGN_FROM && <g data-zz="" display="none" fontFamily={FONT} fontWeight={800} fill={INK} stroke="none"><text x={x + (small ? 3 : 9)} y={y + (small ? 32 : 36)} fontSize={15}>z</text><text x={x + (small ? 8 : 17)} y={y + (small ? 20 : 22)} fontSize={19}>Z</text></g>}
    </svg>
  );
}
