import { createHash } from "node:crypto";
import { idWords, type Lean, looksAround, typedKey } from "./desktop.around.ts";
import { badClaim } from "./desktop.claim.ts";
import { badControl, CLEAR_FORM, EDGES, goalOf, isAppleMenu, isControl, OLD_DASHBOARD } from "./desktop.controls.ts";
import { alwaysAsks, closesOnly, hidesText } from "./desktop.guarded.ts";
import { fileMayLeave, mayLeave } from "./desktop.leaves.ts";
import { POINTS_MAX, STROKES_MAX } from "./desktop.path.ts";
import { neverApp, protectedApp } from "./desktop.programs.ts";
import { intoRule, panelRule, pathByHand, pathRule } from "./desktop.saves.ts";
import { startRule } from "./desktop.starts.ts";
import { READ_FROM_MAX, SPEAKS, SPEAKS_CLEAR, TEXT_MAX, type Act, type Agent, type AskDetail, type Closes, type Hold, type Kind, type Opens, type Place, type Point, type Probe, type Risk, type Target, type Verdict, type WindowOp, type Zone } from "./desktop.types.ts";
import { holdsLogin, isBareStop, isEnding, isOtherRisk, isVague, riskOf, tidy, withoutReplacing } from "./desktop.words.ts";
import { FINDER_ID, inSpotlight, isEndingItem, isEndingKey, isMenuItem, isSwitchKey, isTab, isUnsaidEnd, keysIn, opensKnown, unsaid, zoneRule } from "./desktop.zones.ts";

export { neverApp, protectedApp };

// The rules that decide whether an agent's action goes, is asked or is refused (docs/plans/desktop-build-t2081.md §7).
// Pure. A rule that cannot decide never lets the action go.

/** Longest name shown in a question. */
const NAME_MAX = 160;
/** Enter in typed text, also the Unicode line and paragraph separators. */
export const NEWLINE_RE = /[\r\n\p{Zl}\p{Zp}]/u;

// ---- input ----

const MODIFIERS: Record<string, string> = { cmd: "cmd", command: "cmd", shift: "shift", alt: "alt", option: "alt", opt: "alt", ctrl: "ctrl", control: "ctrl", fn: "fn" };
const KEY_ALIASES: Record<string, string> = { return: "enter", escape: "esc", page_up: "pageup", page_down: "pagedown", arrowup: "up", arrowdown: "down", arrowleft: "left", arrowright: "right" };
const NAMED_KEYS = new Set(["enter", "esc", "tab", "space", "backspace", "delete", "up", "down", "left", "right", "pageup", "pagedown", "home", "end",
  ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`)]);

/** "cmd+shift+s" as modifiers and one key; null when a name is unknown or there is not exactly one key. */
export function parseKeys(keys: string): { mods: string[]; key: string } | null {
  const parts = keys.toLowerCase().split("+").map((p) => p.trim());
  // "+" and "shift++": the plus sign is itself the key, not a separator.
  if (parts.length > 1 && parts.at(-1) === "" && parts.at(-2) === "") parts.splice(-2, 2, "+");
  const last = parts.pop() ?? "";
  const key = KEY_ALIASES[last] ?? last;
  if (!NAMED_KEYS.has(key) && !/^[\x21-\x7e]$/.test(key)) return null;
  const mods = parts.map((p) => (Object.hasOwn(MODIFIERS, p) ? MODIFIERS[p]! : ""));
  return mods.includes("") ? null : { mods: [...new Set(mods)].sort(), key };
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const onlyHas = (o: Record<string, unknown>, ...fields: string[]) => Object.keys(o).every((k) => fields.includes(k));
const count = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0;

function badPoint(at: unknown, what: string): string | null {
  if (!isRecord(at)) return `${what} is missing: give an element number or --px x,y.`;
  if ("ref" in at) return count(at.ref) ? null : `${what}: the element number must be 0 or more.`;
  const px = at.px;
  const ok = Array.isArray(px) && px.length === 2 && px.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0);
  return ok ? null : `${what}: a pixel is two numbers of 0 or more, as x,y.`;
}

const VERBS: Record<Act["verb"], true> = { click: true, drag: true, scroll: true, type: true, key: true, fill: true, hover: true, draw: true, set: true, select: true, pick: true, choose: true, window: true, file: true, clear: true };
const isVerb = (v: unknown) => typeof v === "string" && Object.hasOwn(VERBS, v);
const UNKNOWN_ACTION = "Unknown action: use click, drag, scroll, type, key, fill, hover, draw, set, select, pick, choose, window, file or clear.";
const isFilled = (v: unknown): v is string => typeof v === "string" && !!v.trim();
const areNumbers = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length === n && v.every((x) => typeof x === "number" && Number.isFinite(x));

/** `fill` clicks a field and types into it: every rule about typed text holds for both. */
const typing = <T extends { verb?: unknown }>(act: T): act is T & { verb: "type" | "fill" } => act.verb === "type" || act.verb === "fill";

const HOLDS: Record<Hold, true> = { shift: true, alt: true, cmd: true, ctrl: true };
const TIMES_MIN = 2, TIMES_MAX = 50, HELD_MIN_MS = 100, HELD_MAX_MS = 10_000;

/** A left click, once, not held: what ctrl, check and uncheck go with. */
export const isPlainClick = (act: Record<string, unknown>) => act.verb === "click" && (act.button ?? "left") === "left" && (act.count ?? 1) === 1 && act.ms === undefined;

function badHold(act: Record<string, unknown>): string | null {
  const { hold, button } = act;
  if (hold === undefined) return null;
  if (act.verb !== "click" && act.verb !== "drag" && act.verb !== "scroll") return "--hold works only with click, drag and scroll.";
  if (!Array.isArray(hold) || !hold.every((h) => typeof h === "string" && Object.hasOwn(HOLDS, h)) || new Set(hold).size !== hold.length) return "--hold takes shift, alt, cmd or ctrl, each once.";
  if (hold.length && (button === "right" || button === "middle")) return "--hold does not work with a right or middle click.";
  return hold.includes("ctrl") && act.verb !== "scroll" && !isPlainClick(act) ? "ctrl goes with a plain click or a scroll only: it is a right click." : null;
}

/** How often or how long, which only a click and a key may say. */
function badRepeat(act: Record<string, unknown>): string | null {
  const { verb, ms, times, pauseMs } = act;
  if (ms !== undefined && !within(ms, HELD_MIN_MS, HELD_MAX_MS)) return `A button or key is held ${HELD_MIN_MS} ms to ${HELD_MAX_MS / 1000} s.`;
  if (times !== undefined && !within(times, TIMES_MIN, TIMES_MAX)) return `A key is pressed ${TIMES_MIN} to ${TIMES_MAX} times, such as key right x5.`;
  if (times !== undefined && ms !== undefined) return "Give a key either x5 or --for, not both.";
  if (pauseMs !== undefined && !within(pauseMs, 1, PAUSE_MAX_MS)) return `A drag pauses 1 ms to ${PAUSE_MAX_MS / 1000} s.`;
  return verb === "click" && ms !== undefined && ((act.button ?? "left") !== "left" || (act.count ?? 1) !== 1) ? "Press and hold is a single left click." : null;
}

function badScroll(act: Record<string, unknown>): string | null {
  const { dx, dy, edge, until } = act;
  if ([dx ?? dy, edge, until].filter((way) => way !== undefined).length > 1) return "Scroll by dx,dy, to an edge or to a name: one of them.";
  if (edge !== undefined) return typeof edge === "string" && EDGES.has(edge) ? null : "An edge is top, bottom, left or right.";
  if (until !== undefined) return badNamed(until);
  return Number.isFinite(dx) && Number.isFinite(dy) && (dx !== 0 || dy !== 0) ? null : "--by needs two numbers dx,dy that are not both 0.";
}

/** All points of a drawing this near each other are a press. */
const PRESS_SPAN = 3;
const NO_LENGTH = "This line has no length. Use click for a press.";
/** A stroke within the size of a button, which would take it for a press. */
const BUTTON_SPAN = 48;
const isDot = (stroke: readonly (readonly number[])[]): boolean => [0, 1].every((i) => {
  const all = stroke.map((p) => p[i]!);
  return Math.max(...all) - Math.min(...all) <= BUTTON_SPAN;
});
export const hasDot = (act: Act): boolean => act.verb === "draw" && act.strokes.some(isDot);
export const isDots = (act: Act): boolean => act.verb === "draw" && act.strokes.every(isDot);

function badStrokes(strokes: unknown): string | null {
  if (!Array.isArray(strokes) || !strokes.length || strokes.length > STROKES_MAX) return `A drawing has 1 to ${STROKES_MAX} strokes.`;
  let points = 0, [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const stroke of strokes) {
    if (!Array.isArray(stroke) || !stroke.length) return "Each stroke needs at least one point.";
    points += stroke.length;
    if (points > POINTS_MAX) return `The drawing has more than ${POINTS_MAX} points.`;
    if (!stroke.every((p) => areNumbers(p, 2))) return "Each point of a drawing is two numbers x,y.";
    for (const [x, y] of stroke as [number, number][]) [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
  }
  return Math.hypot(right - left, bottom - top) <= PRESS_SPAN ? NO_LENGTH : null;
}

const WINDOW_OPS: Record<WindowOp, true> = { move: true, size: true, fill: true, left: true, right: true, min: true, full: true, close: true };
/** Points of the whole screen: the main display's top left corner is 0,0. */
const MOVE_MAX = 20_000, SIZE_MIN = 100, SIZE_MAX = 10_000;

/** Each op with its own numbers only. */
function badWindow({ op, x, y, w, h }: Record<string, unknown>): string | null {
  if (typeof op !== "string" || !Object.hasOwn(WINDOW_OPS, op)) return "A window takes move, size, fill, left, right, min, full or close.";
  const move = op === "move", size = op === "size";
  if ((!move && [x, y].some((n) => n !== undefined)) || (!size && [w, h].some((n) => n !== undefined))) return "Only move takes x,y and only size a width and height.";
  if (move && ![x, y].every((n) => within(n, -MOVE_MAX, MOVE_MAX))) return `A window is moved to x,y from ${-MOVE_MAX} to ${MOVE_MAX}: window move 0,40`;
  return size && ![w, h].every((n) => within(n, SIZE_MIN, SIZE_MAX)) ? `A window is ${SIZE_MIN} to ${SIZE_MAX} points wide and high: window size 900x700` : null;
}

const FILE_PATH_MAX = 1_024;
const BAD_FILE = 'file takes a whole path, from / or ~/: file "~/Pictures/a.png"';
const NO_FILE_WINDOW = "No Open or Save window is in front.";
/** The path is never quoted. */
const badFile = (path: unknown): string | null =>
  typeof path === "string" && /^~?\/.*[^/\s]/.test(path) && Array.from(path).length <= FILE_PATH_MAX && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(path) ? null : BAD_FILE;

/** What is wrong with an action, in words for the agent (typed text and paths are never quoted); null when nothing is. */
export function badInput(act: unknown): string | null {
  if (!isRecord(act) || !isVerb(act.verb)) return UNKNOWN_ACTION;
  if (!isFilled(act.snap)) return "--snap is missing: run `desktop see` and use its id.";
  if (act.verb === "clear") return onlyHas(act, "verb", "snap") ? null : CLEAR_FORM;
  const hold = badHold(act) ?? badRepeat(act);
  if (hold) return hold;
  if (typing(act)) {
    if (typeof act.text !== "string") return "The text to type is missing.";
    if (act.verb === "type" && !act.text) return "The text to type is empty.";
    if (Array.from(act.text).length > TEXT_MAX) return `The text is longer than ${TEXT_MAX} characters.`;
    return act.verb === "fill" ? badPoint(act.at, "The target") : null;
  }
  if (act.verb === "key") return typeof act.keys === "string" && parseKeys(act.keys) ? null : "Unknown key: use names such as enter, tab, esc or cmd+s.";
  if (act.verb === "draw") return (act.at === undefined ? null : badPoint(act.at, "The target")) ?? badStrokes(act.strokes);
  if (act.verb === "window") return badWindow(act);
  if (act.verb === "file") return badFile(act.path);
  if (act.verb === "choose" && isControl(act)) return badControl(act); // the menu bar is its place
  const at = badPoint(act.at, "The target");
  if (at || act.verb === "hover") return at;
  if (isControl(act)) return badControl(act);
  if (act.verb === "drag") return badPoint(act.to, "--to");
  if (act.verb === "scroll") return badScroll(act);
  const { button = "left", count: times = 1 } = act;
  if (button !== "left" && button !== "right" && button !== "middle") return "The button is left, right or middle.";
  if (times !== 1 && times !== 2 && times !== 3) return "The click count is 1, 2 or 3.";
  return (button === "middle" && times !== 1) || (button === "right" && times === 3) ? "Three clicks are left clicks, and a middle click goes once." : null;
}

// ---- a list of steps ----

const STEPS_MAX = 50, STEP_NAME_MAX = 200, NTH_MAX = 999, APP_NAME_MAX = 100, PATH_MAX = 200_000;
const WAIT_MIN_MS = 100, WAIT_MAX_MS = 60_000, PAUSE_MAX_MS = 5_000;
const KINDS: Record<Kind, true> = { button: true, link: true, field: true, checkbox: true, radio: true, menu: true, tab: true, row: true, image: true, text: true };

const within = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
const isBox = (v: unknown) => areNumbers(v, 4) && v[2]! > 0 && v[3]! > 0;

function badNamed(v: unknown): string | null {
  if (!isRecord(v) || !isFilled(v.name) || v.name.length > STEP_NAME_MAX) return `A name has 1 to ${STEP_NAME_MAX} characters.`;
  if (v.kind !== undefined && !(typeof v.kind === "string" && Object.hasOwn(KINDS, v.kind))) return `Unknown kind: use ${Object.keys(KINDS).join(", ")}.`;
  if (v.nth !== undefined && !within(v.nth, 1, NTH_MAX)) return `The number after # is 1 to ${NTH_MAX}.`;
  return v.starts === undefined || v.starts === true ? null : "A name's beginning is marked with … at its end.";
}

const ZONES: Record<Zone, true> = { menubar: true, dock: true, desktop: true, notifications: true };
/** One of the places of macOS itself, not a window. */
export const isZone = (at: unknown): at is Zone => typeof at === "string" && Object.hasOwn(ZONES, at);
export const PLACELESS = "app, menu, window and a plain wait take no in. The window that a step before it names stays the one at work.";

/** What is wrong with a place; null when nothing is. */
export function badPlace(place: unknown): string | null {
  if (isRecord(place) && isZone(place.at)) return null;
  if (!isRecord(place) || place.at !== "window") return "A place is a window's title, menubar, dock, desktop or notifications.";
  return badNamed({ name: place.title, nth: place.nth, starts: place.starts });
}

function badStepPlace({ do: does, place, act }: Record<string, unknown>): string | null {
  if (place === undefined) return null;
  const bad = badPlace(place);
  if (bad) return bad;
  const windowOnly = does === "front" || (isRecord(act) && act.verb === "window");
  const none = does === "app" || does === "pause" || (isRecord(act) && act.verb === "choose") || (windowOnly && isZone((place as Place).at));
  return none ? PLACELESS : null;
}

/** Two places of one drag: a number or pixel belongs to one look, so both ends go by name. */
function badStepEnd({ act, place, end }: Record<string, unknown>): string | null {
  if (end === undefined) return null;
  if (!isRecord(act) || act.verb !== "drag" || place === undefined) return "Only a drag that says where it begins ends in another place.";
  const { at, to } = act;
  const named = isRecord(at) && "name" in at && isRecord(to) && ("name" in to || isMiddle(to));
  return badPlace(end) ?? (named ? null : "Between two places both ends of a drag go by name.");
}
const isMiddle = (to: unknown): boolean => isRecord(to) && to.middle === true && Object.keys(to).length === 1;

const NEEDS_SNAP = "An element number or a pixel needs --snap: run `desktop see` and use its id.";

/** A place in a step: a name, or an element number or pixel of the look `snap`. */
function badSpot(at: unknown, what: string, hasSnap: boolean): string | null {
  if (!isRecord(at)) return `${what} is missing: give a name, an element number or x,y.`;
  if (["name", "ref", "px"].filter((k) => k in at).length !== 1) return `${what} is one of: a name, an element number or x,y.`;
  if ("name" in at) return badNamed(at);
  return badPoint(at, what) ?? (hasSnap ? null : NEEDS_SNAP);
}

function badStepAct({ act, set, end }: Record<string, unknown>, hasSnap: boolean): string | null {
  if (!isRecord(act) || !isVerb(act.verb) || act.verb === "draw") return UNKNOWN_ACTION;
  const placed = act.verb !== "type" && act.verb !== "key" && act.verb !== "choose" && act.verb !== "window" && act.verb !== "file";
  const spot = (placed ? badSpot(act.at, "The target", hasSnap) : null) ?? (act.verb === "drag" && !(end !== undefined && isMiddle(act.to)) ? badSpot(act.to, "The end of the drag", hasSnap) : null);
  if (spot) return spot;
  // The places are checked; the rest is judged by the rules of a single command.
  const bad = badInput({ ...act, snap: "checked", at: { ref: 0 }, to: { ref: 0 } });
  if (bad || set === undefined) return bad;
  const plain = isPlainClick(act) && !(act.hold as Hold[] | undefined)?.length;
  return typeof set === "boolean" && plain ? null : "check and uncheck are a plain click.";
}

function badStepDraw(step: Record<string, unknown>, hasSnap: boolean): string | null {
  if (typeof step.path !== "string" || !step.path || step.path.length > PATH_MAX) return `The path of a drawing has 1 to ${PATH_MAX} characters.`;
  if (step.viewBox !== undefined && !isBox(step.viewBox)) return "The viewBox is four numbers x,y,w,h with w and h above 0.";
  if (step.in !== undefined && step.box !== undefined) return "Give a drawing either in or at, not both.";
  if (step.in !== undefined) return badSpot(step.in, "The place to draw", hasSnap);
  if (step.box !== undefined && !isBox(step.box)) return "The place to draw is four numbers x,y,w,h with w and h above 0.";
  return hasSnap ? null : NEEDS_SNAP; // the box, or without one the path itself, counts in pixels of the picture
}

export const badAppName = (name: unknown): string | null =>
  isFilled(name) && name.length <= APP_NAME_MAX && !name.includes("/") && !name.trim().startsWith("-") ? null
    : `An app is given by its name: 1 to ${APP_NAME_MAX} characters, no / and no - in front.`;

export const BEHIND_ONLY = "This works only in the window in front. Leave out --behind.";
/** The helper refuses the same with the same words (`clipboardOnly` in native/desktop/Behind.swift). */
export const CLIPBOARD_BEHIND = "The clipboard is the owner's. From behind, put text in with fill or type, and read with see.";

function usesClipboard({ do: does, act }: Record<string, unknown>): boolean {
  if (does !== "act" || !isRecord(act) || act.verb !== "key" || typeof act.keys !== "string") return false;
  const combo = parseKeys(act.keys);
  return !!combo?.mods.includes("cmd") && ["c", "x", "v"].includes(combo.key);
}

/** A step that needs the pointer, the front or a pixel of the picture. What is malformed in it is said by `badStep`. */
function needsFront({ do: does, act, place }: Record<string, unknown>): boolean {
  if (does === "app" || does === "draw" || does === "front" || (isRecord(place) && isZone(place.at))) return true;
  if (does !== "act" || !isRecord(act)) return false;
  if (act.verb === "window") return act.op === "full"; // a full screen is a desktop of its own, which comes to the front
  const pixel = isRecord(act.at) && "px" in act.at;
  const pointer = act.count === 2 || act.count === 3 || act.button === "middle" || act.ms !== undefined; // ms: a held button or key
  return act.verb === "file" || act.verb === "hover" || act.verb === "drag" || act.verb === "draw" || pointer || (Array.isArray(act.hold) && act.hold.length > 0) || pixel;
}

export const CLAIMLESS = "as belongs to a step that presses, types, drags or draws, such as click or key.";
export const BAD_FROM = `--from takes a whole number from 0 to ${READ_FROM_MAX.toLocaleString("en-US")}: --from 20000`;
export const READ_PIXEL = "read takes a name or an element number, not a pixel.";

function badStepRead({ at, from }: Record<string, unknown>, hasSnap: boolean): string | null {
  if (from !== undefined && !within(from, 0, READ_FROM_MAX)) return BAD_FROM;
  if (at === undefined) return null;
  if (isRecord(at) && "px" in at) return READ_PIXEL;
  return badSpot(at, "The target", hasSnap);
}

function badStep(step: Record<string, unknown>, hasSnap: boolean): string | null {
  if (typeof step.text !== "string") return "The step has no text.";
  if (step.do === "act" && isRecord(step.act) && step.act.verb === "clear") return onlyHas(step, "line", "text", "do", "act") && onlyHas(step.act, "verb") ? null : CLEAR_FORM;
  const place = badStepPlace(step) ?? badStepEnd(step);
  if (place) return place;
  const claim = step.claim !== undefined && step.do !== "act" && step.do !== "draw" ? CLAIMLESS : badClaim(step.claim);
  if (claim) return claim;
  switch (step.do) {
    case "front": return null;
    case "app":
      return badAppName(step.name);
    case "act": return badStepAct(step, hasSnap);
    case "draw": return badStepDraw(step, hasSnap);
    case "read": return badStepRead(step, hasSnap);
    case "wait":
      if (typeof step.gone !== "boolean") return "Unknown wait: use wait or wait gone.";
      return badNamed(step.for) ?? (within(step.ms, WAIT_MIN_MS, WAIT_MAX_MS) ? null : `A wait lasts ${WAIT_MIN_MS} ms to ${WAIT_MAX_MS / 1000} s.`);
    case "pause": return within(step.ms, 1, PAUSE_MAX_MS) ? null : `A plain wait lasts 1 ms to ${PAUSE_MAX_MS / 1000} s.`;
    default: return "Unknown step.";
  }
}

/** The first thing wrong in a list of steps, with its line (0: the list itself); never quotes a step. `snap`: the look its numbers and pixels belong to; `behind`: the program whose window need not be in front. */
export function badSteps(steps: unknown, snap?: unknown, behind?: unknown): { line: number; what: string } | null {
  const needs = Array.isArray(steps) && isRecord(steps[0]) && steps[0].do === "needs" ? steps[0] : null;
  const known = !needs || needs.v === SPEAKS || needs.v === SPEAKS_CLEAR;
  if (!known && typeof needs.v === "number" && needs.v > SPEAKS) return { line: 0, what: OLD_DASHBOARD }; // before the steps, which it may not know
  if (!known) return { line: 0, what: "Unknown step." };
  const own: unknown = needs ? (steps as unknown[]).slice(1) : steps;
  if (!Array.isArray(own) || !own.length || own.length > STEPS_MAX) return { line: 0, what: `A list has 1 to ${STEPS_MAX} steps.` };
  if (snap !== undefined && !isFilled(snap)) return { line: 0, what: "--snap is empty: run `desktop see` and use its id." };
  const app = behind === undefined ? null : badAppName(behind);
  if (app) return { line: 0, what: app };
  for (const step of own) {
    if (!isRecord(step) || !within(step.line, 1, Number.MAX_SAFE_INTEGER)) return { line: 0, what: "A step has no line number." };
    const notBehind = behind === undefined ? null : needsFront(step) ? BEHIND_ONLY : usesClipboard(step) ? CLIPBOARD_BEHIND : null;
    const what = notBehind ?? badStep(step, snap !== undefined);
    if (what) return { line: step.line as number, what };
  }
  return null;
}

export const pointText = (p: Point): string => ("ref" in p ? String(p.ref) : p.px.join(","));

// ---- targets ----

/** "AXTextArea" and "textarea" are the same kind. */
const kind = (s: string) => s.toLowerCase().replace(/^ax/, "");
const TEXT_FIELDS = new Set(["textfield", "textarea", "combobox", "searchfield"]);
export const isTextField = (t: Target): boolean => TEXT_FIELDS.has(kind(t.role)) || TEXT_FIELDS.has(kind(t.subrole));
/** They take digits as a text field does, such as the day, month and year of a date in a web page. */
const DIGIT_FIELDS = new Set(["incrementor", "datefield", "timefield", "slider"]);
const DIGITS_RE = /^\d+(?:[-./:]\d+)*$/;
export const cutName = (s: string) => Array.from(s).slice(0, NAME_MAX).join("");
const WINDOW_BUTTONS: Record<string, string> = { closebutton: "Close", minimizebutton: "Minimise", zoombutton: "Zoom", fullscreenbutton: "Zoom" };

/** The element's name; the window's own three buttons are named from their subrole. */
export const nameOf = (t: Target): string => tidy(t.name) || (WINDOW_BUTTONS[kind(t.subrole)] ?? "");

const isText = (v: unknown): v is string => typeof v === "string";
/** A probe the rules cannot read is an error, never a pass. */
function assertTarget(t: Target): void {
  if (![t.role, t.subrole, t.name, t.help].every(isText) || !t.context.every(isText) || !(t.row ?? []).every(isText) || typeof t.secure !== "boolean" || typeof t.trash !== "boolean" || (t.id !== undefined && !isText(t.id))) throw new Error("desktop probe: unreadable target");
}

const OPENS: Record<Opens["kind"], true> = { program: true, folder: true, file: true, other: true };
function assertPrograms({ owner, opens, end, category, web, panel, pastes, paths }: { owner?: unknown; opens?: unknown; end?: unknown; category?: unknown; web?: unknown; panel?: unknown; pastes?: unknown; paths?: unknown }): void {
  if (owner !== undefined && !(isRecord(owner) && count(owner.pid) && isText(owner.app) && isText(owner.bundleId))) throw new Error("desktop probe: unreadable owner of the keys");
  if (opens !== undefined && !(isRecord(opens) && isText(opens.kind) && Object.hasOwn(OPENS, opens.kind) && [opens.app, opens.bundleId, opens.category].every((v) => v === undefined || isText(v)) && [undefined, true, false].includes(opens.runs as boolean | undefined))) throw new Error("desktop probe: unreadable program to open");
  if (end !== undefined && !(isRecord(end) && count(end.pid) && count(end.windowId) && [end.app, end.bundleId, end.title].every(isText))) throw new Error("desktop probe: unreadable end of the drag");
  if (category !== undefined && !isText(category)) throw new Error("desktop probe: unreadable category");
  if (web !== undefined && web !== true) throw new Error("desktop probe: unreadable web content");
  if (pastes !== undefined && pastes !== "files") throw new Error("desktop probe: unreadable clipboard");
  if (panel !== undefined && !(isRecord(panel) && (panel.kind === "open" || panel.kind === "save") && isText(panel.button) && [undefined, true].includes(panel.own as true | undefined))) throw new Error("desktop probe: unreadable Open or Save window");
  if (paths !== undefined && !(Array.isArray(paths) && paths.every(isText))) throw new Error("desktop probe: unreadable folder");
}

const sha256 = (v: unknown): string => createHash("sha256").update(JSON.stringify(v)).digest("hex");

/** "move 0,40", "size 900x700", "left". */
const windowText = (act: Extract<Act, { verb: "window" }>): string => act.op + (act.op === "move" ? ` ${act.x},${act.y}` : act.op === "size" ? ` ${act.w}x${act.h}` : "");

/** What a yes covers: this agent, app, element and input. Anything else asks again. */
export function askKey(agent: Agent, act: Act, probe: Probe): string {
  const t = probe.target;
  const name = nameOf(t);
  const input = typing(act) ? act.text : act.verb === "key" ? act.keys : "";
  // What only closes does the same whatever stands around it, and a list that changes every second would make each yes old at once. The spot holds the window.
  const closes = closesOnly(act, probe);
  if (closes) return sha256(["closes", closes, agent.id, probe.pid, probe.bundleId, act.verb, input, probe.effect ?? null, act.verb === "choose" ? name : null, closes === "program" ? null : probe.spot]);
  const click =act.verb === "click" ? [act.button ?? "left", act.count ?? 1] : null;
  const hold = "hold" in act ? [...(act.hold ?? [])].sort() : [];
  // How often, how long and where to: a yes for one press never covers five, nor a click a hold.
  const { times, ms, pauseMs, edge, until } = act as { times?: number; ms?: number; pauseMs?: number; edge?: string; until?: unknown };
  // With a place the points count from its corner, without one they are pixels: the same numbers draw elsewhere.
  const drawing = act.verb === "draw" ? sha256([!!act.at, act.strokes]) : null;
  const goal = isControl(act) ? goalOf(act) : null;
  const to = probe.to ? [probe.to.role, nameOf(probe.to), probe.to.trash, probe.to.context] : null;
  // The same name stands for something else in another place, under another panel, or once it opens another program.
  const { owner, opens, where, pastes } = probe;
  const opened = opens ? [opens.kind, opens.app ?? null, opens.bundleId ?? null, opens.category ?? null, !!opens.runs] : null;
  const place = [where === "behind" ? null : (where ?? null), owner?.bundleId ?? null, opened, t.id ?? null, pastes ?? null];
  const win = act.verb === "window" ? windowText(act) : null;
  // Two elements can look alike: the spot tells them apart, and stays the same in a new look.
  const parts = [place, win, agent.id, probe.bundleId, act.verb, t.role, t.subrole, name, t.help, t.context, probe.effect ?? null, input, click, to, probe.spot, hold, probe.on ?? null, drawing, goal, times ?? null, ms ?? null, pauseMs ?? null, edge ?? null, until ?? null];
  // Another program, window or element there is another drop. Without one the key is as it always was.
  const { end, to: drop } = probe;
  if (end) parts.push([end.bundleId, end.app, end.windowId, end.title, drop?.subrole ?? null, drop?.help ?? null, drop?.row ?? null, drop?.id ?? null]);
  // The same button in another window, or with another file or folder chosen.
  if (probe.panel || probe.paths) parts.push([probe.panel ?? null, probe.paths ?? null, probe.title]);
  if (act.verb === "file") parts.push([act.path, pathRule(act.path), probe.app, probe.title, probe.panel?.kind ?? null]);
  return sha256(parts);
}

// ---- rules ----

/** The program in front, the one whose panel has the keys and the one a drag ends in: the strictest rule holds. */
const programsOf = (p: Probe): { bundleId: string; app: string }[] => [p, p.owner, p.end].filter((q) => q !== undefined);
export const isProtected = (p: Probe): boolean => programsOf(p).some((q) => protectedApp(q.bundleId, q.app));

/** The "Hands-free" page, in any browser (also one we do not know). An editor or terminal with such a title is asked. */
export function isOwnPage({ bundleId, app, title }: { bundleId: string; app: string; title: string }): boolean {
  const words = tidy(title).toLowerCase();
  return !protectedApp(bundleId, app) && ["mouse", "keyboard", "claude-manager"].every((w) => words.includes(w));
}

/** A folder or document only has its own name, which may be "Passwords". */
const opensNever = ({ kind, app, bundleId }: Opens): boolean => neverApp(bundleId ?? "", kind === "folder" || kind === "file" ? "" : (app ?? ""));
const isNever = (p: Probe): boolean =>
  programsOf(p).some((q) => neverApp(q.bundleId, q.app)) || (!!p.opens && opensNever(p.opens)) || isOwnPage(p) || (!!p.end && isOwnPage(p.end));

const isOurWindow = (p: Probe) => /claude-manager/i.test(`${p.title}\n${p.end?.title ?? ""}`) || programsOf(p).some((q) => q.bundleId.toLowerCase().startsWith("com.makuro.claude-manager") || /claude-manager/i.test(q.app));

/** Where the names inside are only selected; in a pop-up, menu button or combo box choosing one acts. */
const LISTS = new Set(["list", "table", "outline"]);
const isPickInList = (act: Act, t: Target) => act.verb === "pick" && LISTS.has(kind(t.role));

/** The menu item or value the agent names itself: judged like the names of the element. */
const chosen = (act: Act): string[] => (act.verb === "choose" ? act.path.slice(-1) : act.verb === "pick" ? act.rows : []);
/** What an act is about: its element, or the menu item it names. */
export const aboutOf = (act: Act, t: Target): string => nameOf(t) || (act.verb === "choose" ? tidy(act.path.at(-1)!) : "");

/**
 * A menu item whose own name ends in dots only opens a window, and that window's button is judged when it is pressed. The dots of
 * the asked path prove nothing: there they also mean how a name begins, so "Replace…" may reach "Replace All".
 */
const opensWindow = (act: Act, t: Target): boolean =>
  (act.verb === "choose" || (isPlainClick(act) && act.verb === "click" && !act.hold?.length)) && isMenuItem(t) && nameOf(t).endsWith("...");

/**
 * The first risky word on the elements, or in the dialog when the button's own name says nothing. With `names` false only
 * the menu command or default button (`effect`) is looked at.
 */
function risky(act: Act, probe: Probe, names: boolean, lean: Lean): Extract<Verdict, { ask: unknown }> | null {
  const targets = !names ? [] : probe.to ? [probe.target, probe.to] : [probe.target];
  const effect = tidy(probe.effect ?? "");
  const said = names ? chosen(act) : [];
  // A bare "Stop" does not say what it stops; its id may.
  const words = [...targets.flatMap((t) => [nameOf(t), t.help, isBareStop(nameOf(t)) ? idWords(t.id ?? "") : ""]), ...said];
  const own = opensWindow(act, probe.target) ? words.map(withoutReplacing) : words;
  const vague = [...targets.map(nameOf), ...said, effect].some(isVague);
  if (vague) lean.around = true; // also when nothing risky is there now
  const texts = [...own, effect, ...(vague ? [probe.target, probe.to].flatMap((t) => t?.context ?? []) : [])];
  const found = riskOf(texts) ?? (texts.some(isOtherRisk) ? "send" : texts.some(isEnding) ? "protected-app" : null);
  if (!found) return null;
  const onElement = own.some((t) => riskOf([t]) || isEnding(t)) || !effect;
  return { ask: found, name: (onElement ? aboutOf(act, probe.target) : effect) || effect || probe.app };
}

const CARET_KEYS = new Set(["up", "down", "left", "right", "home", "end"]);
const PLAIN_KEYS = new Set([...CARET_KEYS, "tab", "esc", "pageup", "pagedown"]);
/** In a text field these only move the caret or mark text, by word, line or the whole of it; in a list alt or cmd make them commands. */
const movesCaret = ({ mods, key }: { mods: string[]; key: string }, t: Target): boolean =>
  CARET_KEYS.has(key) && isTextField(t) && mods.every((m) => m === "alt" || m === "cmd" || m === "shift");
/** In a text field they remove characters; anywhere else they remove the selected item. */
const DELETE_KEYS = new Set(["backspace", "delete"]);
const EDIT_KEYS = new Set(["c", "v", "x", "a", "z", "f"]);
const TEXT_APPS = new Set(["com.apple.textedit", "com.apple.notes", "com.apple.iwork.pages", "com.apple.pages"]);
/** They keep everything on this Mac and can undo it. Finder by its id: FINDER_ID may not be there yet while the modules load each other. */
const KEEPS_HERE = new Set([...TEXT_APPS, "com.apple.finder", "com.apple.preview", "com.apple.iwork.numbers", "com.apple.numbers", "com.apple.iwork.keynote", "com.apple.keynote", "com.apple.stickies", "com.apple.freeform"]);

export const BROWSER_IDS: ReadonlySet<string> = new Set([
  "com.apple.safari", "com.apple.safaritechnologypreview", "com.google.chrome", "com.google.chrome.beta", "com.google.chrome.dev", "com.google.chrome.canary",
  "org.chromium.chromium", "com.microsoft.edgemac", "com.brave.browser", "org.mozilla.firefox", "company.thebrowser.browser", "com.vivaldi.vivaldi", "com.operasoftware.opera",
]);
const ADDRESS_NAME_RE = /\b(?:address|search|alamat|pencarian|penelusuran|cari)\b/i;
/** The helper cuts a field's text here; what was cut off cannot be judged. */
const ENTER_IN_MAX = 300;

/** True for an address or search words; false for a scheme that runs or opens something other than a web page. */
function isAddress(text: string): boolean {
  // A browser drops these inside an address, so "java<tab>script:" is still a script.
  const s = text.replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "").normalize("NFKC").trimStart();
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(s)?.[1]?.toLowerCase();
  if (!scheme || scheme === "http" || scheme === "https") return true;
  // A host with its port, such as localhost:3000 (one in digits or [IPv6] is no scheme). "tel:112" looks alike and calls.
  return /^(?:localhost|[^:/?#@\s]*\.[^:/?#@\s]*):\d{1,5}(?:[/?#]|$)/i.test(s);
}

/** The focused field when it is a browser's own, not a web page's; null otherwise. */
function browserField(p: Probe): Record<string, unknown> | null {
  const field: unknown = p.enterIn;
  return BROWSER_IDS.has(keysIn(p)) && isRecord(field) && field.web === false ? field : null;
}

/** What Enter would open from such a field is an address or search words. */
function opensAddress({ text }: Record<string, unknown>, typed: string): boolean {
  if (!isText(text) || (text.length >= ENTER_IN_MAX && !/^https?:/i.test(text))) return false;
  // Also joined: a scheme may be half in the field and half in the typed text.
  return [text, typed, text + typed].every(isAddress);
}

/** Enter only types a new line, searches or opens an address here. */
function enterIsHarmless(p: Probe, typed: string): boolean {
  const { role, subrole } = p.target;
  const own = browserField(p);
  // A browser's own search field also takes addresses, so what it opens is checked whatever its name.
  if (kind(subrole) === "searchfield" || kind(role) === "searchfield") return !own || opensAddress(own, typed);
  if (TEXT_APPS.has(keysIn(p)) && kind(role) === "textarea") return true;
  return !!own && isTextField(p.target) && ADDRESS_NAME_RE.test(nameOf(p.target)) && opensAddress(own, typed);
}

/** Roles that say no more than that nothing known has the keyboard. */
const NO_FOCUS = new Set(["", "unknown", "window", "application", "sheet", "dialog"]);
const hasNoFocus = (t: Target): boolean => NO_FOCUS.has(kind(t.role)) || kind(t.subrole).endsWith("dialog");

/** Enter on a control of a program that keeps everything here. An Open or Save window, a program and a file nobody can name are not among it. */
const enterStaysHere = (p: Probe): boolean =>
  KEEPS_HERE.has(keysIn(p)) && !hasNoFocus(p.target) && !p.panel && (!p.opens || (p.opens.kind !== "program" && opensKnown(p.opens)));

/** What no rule can tell the consequence of; the word is the risk of the question about it. */
export type Unknown = Extract<Risk, "unnamed" | "enter" | "shortcut" | "protected-app">;
/** A `Verdict`, or that nobody here knows what the action leads to; its name is the element's own, "" without one. ours: in claude-manager's own window. closes: it asks only because it closes this. */
export type Judged = Exclude<Verdict, { ask: Risk }> | { ask: Risk; name: string; ours?: true; closes?: Closes } | { unknown: Unknown; name: string };

/** Enter: a default button that passed the word check, or a place where Enter does nothing risky. */
function enter(probe: Probe, modified: boolean, typed = ""): Judged {
  if (tidy(probe.effect ?? "") || (!modified && (enterIsHarmless(probe, typed) || enterStaysHere(probe)))) return { go: true };
  const name = nameOf(probe.target);
  return probe.opens?.runs ? { ask: "enter", name } : { unknown: "enter", name }; // a script or an installer is no unknown
}

const CALCULATOR_ID = "com.apple.calculator";
const CALCULATOR_TEXT_RE = /^[0-9+\-*/=.,%() ]+$/;
const CALCULATOR_KEYS = new Set(["enter", "esc", "backspace", "delete"]);

/** Calculating changes nothing on the Mac. */
function isCalculating(act: Act, p: Probe): boolean {
  if (keysIn(p) !== CALCULATOR_ID) return false;
  if (typing(act)) return CALCULATOR_TEXT_RE.test(act.text);
  if (act.verb !== "key") return false;
  const { mods, key } = parseKeys(act.keys)!;
  return mods.every((m) => m === "shift") && (CALCULATOR_KEYS.has(key) || (key.length === 1 && CALCULATOR_TEXT_RE.test(key)));
}

/** Calculator's own buttons that take away what was typed, like the keys delete and backspace. */
const CALCULATOR_CLEARS = new Set(["delete", "clear", "all clear", "ac", "c", "hapus", "hapus semua", "bersihkan"]);
const DECLINE_RE = /^(?:cancel|no|batal|batalkan|tidak)$/i;
const SENTENCE_RE = /\p{L}.*[.?!]$/u;

/**
 * Whether these texts around a button are those of a question. The helper does not say that it sits in a sheet, but gives the
 * sheet's texts then. Only the words of deleting count: the keypad itself has "Change Sign".
 */
const isQuestion = (context: string[]): boolean =>
  context.map(tidy).some((s) => !CALCULATOR_CLEARS.has(s.toLowerCase()) && (riskOf([s], ["delete"]) !== null || isVague(s) || DECLINE_RE.test(s) || SENTENCE_RE.test(s)));

/** Several words that are no name: "This cannot be undone", but not "Google Chrome Helper". Letters without a small form count by their number. */
const isMessage = (s: string): boolean => {
  const words = s.split(/\s+/).filter((w) => /\p{L}/u.test(w));
  return (words.length > 1 && words.some((w) => /^\P{L}*\p{Ll}/u.test(w))) || (s.match(/\p{Lo}/gu)?.length ?? 0) > 5;
};

/**
 * The texts around a target that ask, warn or tell something. New ones make it another press; what else changes there does not:
 * a clock, a meter, a list of processes. Without `messages` only those that ask or warn: "All changes saved" comes while one draws.
 */
export const warnings = (context: string[], messages = true): string[] =>
  context.map(tidy).filter((s) => riskOf([s]) !== null || isOtherRisk(s) || isEnding(s) || isVague(s) || DECLINE_RE.test(s) || SENTENCE_RE.test(s) || /\?|\by\/n\b/i.test(s) || (messages && isMessage(s)))
    .map((s) => s.replace(/\p{N}+/gu, ""));

function isClearingCalculator(act: Act, p: Probe, lean: Lean): boolean {
  const t = p.target, effect = tidy(p.effect ?? "");
  if (keysIn(p) !== CALCULATOR_ID || act.verb !== "click" || isMenuClick(act) || act.hold?.length || p.to) return false;
  if (kind(t.role) !== "button" || !CALCULATOR_CLEARS.has(nameOf(t).toLowerCase()) || riskOf([effect]) || isOtherRisk(effect)) return false;
  if (t.row?.length) return false; // an entry of the history, which it would delete
  lean.around = true;
  return !isQuestion(t.context);
}

const NAMELESS_ROLES = new Set(["textfield", "textarea", "combobox", "searchfield", "scrollarea", "scrollbar", "tabgroup", "tab", "row"]);
const NAMELESS_SUBROLES = new Set(["searchfield", "securetextfield", "tabbutton", "tablerow", "outlinerow"]);

const isKnown = (t: Target): boolean => !!nameOf(t) || NAMELESS_ROLES.has(kind(t.role)) || NAMELESS_SUBROLES.has(kind(t.subrole));

/** A drag also by where it ends. */
function unnamed(act: Act, { target, to }: Probe): Judged {
  // A drawing on something a press would trigger is refused before this.
  if (act.verb === "scroll" || (act.verb === "draw" && !hasDot(act)) || (isKnown(target) && (act.verb !== "drag" || isKnown(to!)))) return { go: true };
  return { unknown: "unnamed", name: nameOf(target) };
}

/** A right click, also as ctrl-click: it opens the element's menu. */
export const isMenuClick = (act: Extract<Act, { verb: "click" }>): boolean => act.button === "right" || !!act.hold?.includes("ctrl");

/** False where the action does nothing by itself, so the element's own words say nothing about it. */
function namesCount(act: Act, t: Target): boolean {
  if (act.verb === "scroll") return false;
  // In a text field a plain, double or triple click only places the caret or marks text.
  if (act.verb === "click") return isMenuClick(act) || act.button === "middle" || act.ms !== undefined || !(isTextField(t) || (isPlainClick(act) && isTab(t)));
  if (typing(act)) return NEWLINE_RE.test(act.text) || !isTextField(t);
  if (act.verb !== "key") return !isPickInList(act, t);
  const keys = parseKeys(act.keys)!, { mods, key } = keys;
  if (movesCaret(keys, t)) return false;
  // A shortcut is judged by its menu item, or by the witnesses: the name of the text it is pressed in says nothing about it.
  if (mods.some((m) => m !== "shift") && key !== "enter" && isTextField(t)) return false;
  if (mods.join() === "cmd") return !EDIT_KEYS.has(key);
  if (mods.some((m) => m !== "shift")) return true;
  // In a text field these edit what is typed there; a space is a typed character.
  return !(PLAIN_KEYS.has(key) || ((DELETE_KEYS.has(key) || key === "space" || typedKey(act) !== null) && isTextField(t)));
}

/** Space, alone or with shift, after the word check: it types, presses what has the keyboard as a click does, or scrolls. */
function space(act: Act & { verb: "key" }, probe: Probe): Judged {
  const t = probe.target;
  if (isTextField(t)) return { go: true };
  if (hasNoFocus(t)) return tidy(probe.effect ?? "") ? { go: true } : { unknown: "shortcut", name: nameOf(t) };
  // It scrolls or previews there.
  if (LISTS.has(kind(t.role)) || kind(t.role) === "webarea") return { go: true };
  return unnamed(act, probe);
}

const TAB_LEAVES = "A Tab leaves this field. End the text there, look again and type the rest.";
const ENTER_LEAVES = "Enter leaves this field. End the text there, look again and type the rest.";
const ENTER_ALONE = "End the text there and press enter as a step of its own.";
const NO_FIELD = "This is no text field. Use click, then type.";
const NO_TEXT = "This is no text field: select and caret work only in one.";

const NO_KEYS_FIELD = "No text field has the keyboard. Click the field first, then type; for a single key use key.";

/** Controls that take no typed text; letters are commands there. Any other role may be an editor the program draws itself. "browser" is the column view. */
const TAKES_NO_TEXT = new Set(["list", "outline", "browser", "row", "button", "checkbox", "radiobutton", "popupbutton", "menubutton", "menu", "menuitem", "tabgroup", "toolbar",
  "statictext", "link", "disclosuretriangle", "slider"]);
/** Files in Finder; elsewhere a table may be a spreadsheet and an image a canvas. */
const NO_TEXT_IN_FINDER = new Set(["table", "image"]);
function takesNoText(text: string, p: Probe): boolean {
  const role = kind(p.target.role);
  if (isTextField(p.target) || (DIGIT_FIELDS.has(role) && DIGITS_RE.test(text.trim()))) return false;
  return TAKES_NO_TEXT.has(role) || (NO_TEXT_IN_FINDER.has(role) && keysIn(p) === FINDER_ID);
}

/** `fill` reads the field back, so it must still be in it at the end: no Tab, and a line break only where it is text. */
function badFill(text: string, t: Target): string | null {
  if (!isTextField(t)) return NO_FIELD;
  if (text.includes("\t")) return TAB_LEAVES;
  return kind(t.role) !== "textarea" && NEWLINE_RE.test(text) ? ENTER_LEAVES : null;
}

/** A Tab or line break before the last character moves on, and the rest of the text would reach something nobody judged. */
function leavesField(text: string, p: Probe): string | null {
  const area = kind(p.target.role) === "textarea";
  if (area && TEXT_APPS.has(keysIn(p))) return null;
  for (const c of text.replace(/(?:\r\n|.)$/su, "")) {
    if (c === "\t") return TAB_LEAVES;
    if (!area && NEWLINE_RE.test(c)) return ENTER_LEAVES;
  }
  return null;
}

/** What a press would trigger, by role or subrole, with the word the agent reads: no line is drawn there. */
const NOT_CANVAS = new Map(Object.entries({
  button: "button", link: "link", checkbox: "checkbox", switch: "switch", radiobutton: "radio button", menuitem: "menu item", menubaritem: "menu item",
  menubutton: "pop-up", popupbutton: "pop-up", tab: "tab", tabbutton: "tab", row: "row", tablerow: "row", outlinerow: "row", cell: "cell",
  textfield: "text field", searchfield: "text field", textarea: "text area", combobox: "combo box",
}));
const notCanvas = (t: Target): string | undefined => NOT_CANVAS.get(kind(t.subrole)) ?? NOT_CANVAS.get(kind(t.role));

function rules(act: Act, probe: Probe, yesKeys: Set<string>, agent: Agent, lean: Lean = { around: false }): Judged {
  if (badInput(act)) return { refuse: "bad-input" };
  assertTarget(probe.target);
  if (probe.to) assertTarget(probe.to);
  if (![probe.app, probe.bundleId, probe.title, probe.hash, probe.spot].every(isText)) throw new Error("desktop probe: unreadable window");
  if (![undefined, null, true, false].includes(probe.on) || ![undefined, true, false].includes(probe.enabled)) throw new Error("desktop probe: unreadable state");
  if (act.verb === "drag" && !probe.to) throw new Error("desktop probe: no drop target");
  assertPrograms(probe);
  if (isNever(probe)) return { refuse: "never" };
  if (act.verb === "clear") {
    if (!count(probe.notifications)) throw new Error("desktop probe: unreadable notifications");
    return yesKeys.has(askKey(agent, act, probe)) ? { go: true } : { ask: "delete", name: "" }; // never by itself: what is closed is gone
  }
  if (act.verb === "file" && pathRule(act.path) === "never") return { refuse: "never" };
  if (act.verb === "file" && !probe.panel) return { refuse: "bad-input", what: NO_FILE_WINDOW };
  // Moves nothing but the window; what a close asks is the program's own question, read out and not answered. A terminal may ask nothing and end what runs in it.
  if (act.verb === "window" && !(act.op === "close" && (isProtected(probe) || isOurWindow(probe)))) return { go: true };
  if (probe.target.secure || probe.to?.secure) return { refuse: "secure" };
  if (act.verb === "hover") return { go: true }; // presses nothing
  if (probe.enabled === false) return { refuse: "disabled" };
  const byHand = pathByHand(act, probe);
  if (byHand) return { refuse: "bad-input", what: byHand };
  const leaves = act.verb === "fill" ? badFill(act.text, probe.target) : typing(act) ? leavesField(act.text, probe) : null;
  if (leaves) return { refuse: "bad-input", what: leaves };
  if (act.verb === "select" && !isTextField(probe.target)) return { refuse: "bad-input", what: NO_TEXT };
  const into = intoRule(act, probe);
  if (into === "never") return { refuse: "never" };
  const pressed = act.verb === "draw" ? notCanvas(probe.target) ?? (probe.to && notCanvas(probe.to)) : undefined;
  if (pressed) return { refuse: "bad-input", what: `Draw on a canvas, not on a ${pressed}.` };
  if (yesKeys.has(askKey(agent, act, probe))) {
    lean.around = !closesOnly(act, probe);
    return { go: true };
  }
  const ours = isOurWindow(probe) && { ours: true as const };
  const closes = !ours && isProtected(probe) ? closesOnly(act, probe) : undefined;
  const why = ours || (closes && { closes });
  if (act.verb === "window") return { ask: "protected-app", name: probe.app, ...why }; // never its title
  const about = act.verb === "file" ? "" : aboutOf(act, probe.target);
  if (ours || (isProtected(probe) && alwaysAsks(act, probe))) return { ask: "protected-app", name: about || probe.app, ...why };
  if (isProtected(probe) && hidesText(act, probe)) return { refuse: "bad-input", what: ENTER_ALONE };
  const verdict = general(act, probe, into, lean);
  // The words cannot tell a page called "Login Items" from signing in; the second look can, and what it does not know it asks.
  if (isProtected(probe) && "ask" in verdict && verdict.ask === "login" && act.verb === "click" && holdsLogin(nameOf(probe.target))) return { unknown: "protected-app", name: about };
  if (!isProtected(probe) || looksAround(act, probe) || "ask" in verdict || "refuse" in verdict) return verdict;
  // No name: the agent has to say what it is. A scroll and a drawing need none, as everywhere.
  const known = act.verb === "drag" && "unknown" in verdict && verdict.unknown === "unnamed" ? "" : about || (act.verb === "key" ? tidy(probe.effect ?? "") : "");
  return { unknown: "protected-app", name: known || (act.verb === "scroll" || act.verb === "draw" ? probe.app : "") };
}

/** The rules for every program, once nothing about the place itself decided. */
function general(act: Act, probe: Probe, into: ReturnType<typeof intoRule>, lean: Lean): Judged {
  if (act.verb === "file") {
    // Saving keeps the file on this Mac.
    if (probe.panel!.kind === "open" && fileMayLeave(probe)) return { ask: "send", name: probe.app };
    return pathRule(act.path) === "go" ? { go: true } : { ask: "protected-app", name: probe.app };
  }
  if ((act.verb === "choose" && isAppleMenu(act.path)) || isEndingItem(act, probe.target)) return { ask: "protected-app", name: aboutOf(act, probe.target) };
  if (isEndingKey(act, probe)) return { ask: "protected-app", name: tidy(probe.effect ?? "") || (act.verb === "key" ? act.keys : probe.app) };
  if (act.verb === "select") return { go: true }; // changes nothing, whatever the field is called
  // A drawing is a drag that ends on the element it began on.
  if (((act.verb === "drag" || act.verb === "draw") && probe.to?.trash) || (act.verb === "draw" && probe.target.trash)) return { ask: "delete", name: nameOf(probe.target) || "an item" };
  if (act.verb === "drag" && probe.opens?.kind === "program" && protectedApp(probe.opens.bundleId ?? "", probe.opens.app ?? "")) return { ask: "protected-app", name: nameOf(probe.target) || "an item" }; // it may run what is dropped on its icon
  if (act.verb === "drag" && mayLeave(probe)) return { ask: "send", name: nameOf(probe.target) || "an item" };
  if (probe.pastes && fileMayLeave(probe)) return { ask: "send", name: probe.app };
  if (into === "ask") return { ask: "protected-app", name: (act.verb === "drag" && nameOf(probe.target)) || probe.app };
  if (isClearingCalculator(act, probe, lean)) return { go: true };
  // What an Open window is given is read by its program, not run.
  const there = zoneRule(act, probe) ?? (probe.panel ? panelRule(act, probe) : startRule(act, probe));
  // What Spotlight opens and nobody knows; a script or an installer is no unknown.
  if (there && "ask" in there && there.ask === "enter" && !probe.opens?.runs) return { unknown: "enter", name: nameOf(probe.target) };
  if (there) return there;
  // Before the words: he is not asked about a list's name for letters it would not take.
  if (typing(act) && takesNoText(act.text, probe) && !inSpotlight(probe) && !isCalculating(act, probe)) return { refuse: "bad-input", what: NO_KEYS_FIELD };
  const switches = probe.where !== "behind" && isSwitchKey(act);
  const names = !switches && namesCount(act, probe.target) && !(act.verb === "click" && looksAround(act, probe)); // a row of System Settings only opens its page
  const word = risky(act, probe, names, lean);
  if (word) return word;
  if (switches) return { go: true };
  const char = typedKey(act), types = typing(act) || char !== null;
  if (inSpotlight(probe) && types) return { go: true }; // it only searches; what Enter opens is judged by the place
  if (isPickInList(act, probe.target)) return { go: true };
  // Typing into a field sends nothing by itself, but a login is the owner's to start.
  if (types && !names && riskOf([nameOf(probe.target), probe.target.help], ["login"])) return { ask: "login", name: nameOf(probe.target) || probe.app };
  if (isCalculating(act, probe)) return { go: true };
  if (act.verb === "key") {
    const keys = parseKeys(act.keys)!, { mods, key } = keys;
    const held = mods.filter((m) => m !== "shift");
    if (movesCaret(keys, probe.target)) return { go: true };
    if (key === "enter") return enter(probe, held.length > 0);
    if (!held.length && key === "space") return space(act, probe);
    if (!held.length && DELETE_KEYS.has(key)) return isTextField(probe.target) ? { go: true } : { ask: "delete", name: nameOf(probe.target) || probe.app };
    if ((!held.length && PLAIN_KEYS.has(key)) || (mods.join() === "cmd" && EDIT_KEYS.has(key))) return { go: true };
    // "Open" in Finder that has no menu item of its own; what runs was asked about before.
    if (mods.join() === "cmd" && key === "down" && keysIn(probe) === FINDER_ID && opensKnown(probe.opens)) return { go: true };
    if (char !== null && isTextField(probe.target)) return { go: true };
    return tidy(probe.effect ?? "") ? { go: true } : { unknown: "shortcut", name: nameOf(probe.target) };
  }
  if (typing(act)) {
    const t = probe.target;
    if (NEWLINE_RE.test(act.text)) {
      const verdict = enter(probe, false, act.text);
      if ("unknown" in verdict && !isTextField(t)) return { refuse: "bad-input", what: ENTER_ALONE };
      if (!("go" in verdict)) return verdict;
    }
    if (DIGIT_FIELDS.has(kind(t.role)) && DIGITS_RE.test(act.text)) return { go: true };
    // Outside a text field single letters are commands.
    if (!isTextField(t)) return { unknown: "shortcut", name: nameOf(t) };
  }
  return unnamed(act, probe);
}

// ---- what the owner is shown ----

/** The longest shown text a question may be about: the owner reads all of it before a Yes. */
const SHOWN_MAX = 500;

/** The text as the owner can read it: line breaks and Tabs drawn, invisible characters gone. */
const shownText = (text: string): string =>
  text.replace(/\r\n|[\r\n\p{Zl}\p{Zp}]/gu, "↵").replace(/\t/g, "⇥").replace(/[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "");

const PATH_HEAD = 199;
/** Its middle is cut, so that the end of the file's name stays. */
function shownPath(path: string): string {
  const all = Array.from(shownText(path));
  return all.length <= SHOWN_MAX ? all.join("") : [...all.slice(0, PATH_HEAD), "…", ...all.slice(PATH_HEAD + 1 - SHOWN_MAX)].join("");
}

/** The held keys and what they are held for, such as "cmd+click". */
const heldFor = (hold: readonly string[], how: string): string => [...[...hold].sort(), how].join("+");

const heldTime = (ms: number | undefined): string => (ms === undefined ? "" : `, ${ms / 1000} s`);

/** What a question says besides the name: the typed or selected text, the file, the value, rows or menu path, the shortcut, the kind of click, the held keys, how often or how long, or where a drag ends. */
export function detailOf(act: Act, probe: Probe): AskDetail | undefined {
  if (probe.target.secure || probe.to?.secure) return undefined;
  if (typing(act)) return { kind: "text", text: shownText(act.text) };
  if (act.verb === "file") return { kind: "text", text: shownPath(act.path) };
  if (act.verb === "select") return { kind: "text", text: shownText([act.text, act.end].filter(isText).join(" … ")) };
  if (act.verb === "window") return act.op === "close" ? undefined : { kind: "value", text: windowText(act) }; // the question itself says that it closes
  if (act.verb === "set") return { kind: "value", text: act.value };
  if (act.verb === "pick") return { kind: "value", text: act.rows.map((r) => (act.rows.length > 1 ? `“${shownText(r)}”` : shownText(r))).join(", ") };
  if (act.verb === "choose") return { kind: "value", text: act.path.map(shownText).join(" > ") };
  if (act.verb === "key") {
    if (probe.opens?.app && parseKeys(act.keys)?.key === "enter") return { kind: "to", text: cutName(probe.opens.app) };
    if (act.times !== undefined || act.ms !== undefined) return { kind: "keys", text: `${act.keys}${act.times === undefined ? heldTime(act.ms) : ` ×${act.times}`}` };
    return { kind: "keys", text: act.keys }; // the question names what has the keyboard, never the key
  }
  if (act.verb === "click") {
    const how = act.button === "right" ? "right click" : act.button === "middle" ? "middle click" : act.count === 3 ? "triple click" : act.count === 2 ? "double click" : "click";
    const worth = act.button === "middle" || act.count === 3 || act.ms !== undefined || !!act.hold?.length;
    return worth ? { kind: "keys", text: heldFor(act.hold ?? [], how) + heldTime(act.ms) } : undefined;
  }
  if (act.verb !== "drag" || !probe.to) return undefined;
  const drop = nameOf(probe.to) || (probe.to.trash ? "Trash" : "");
  const end = probe.end ? [isUnsaidEnd(probe.to, probe.end) ? "" : cutName(drop), tidy(probe.end.app)].filter(Boolean).join(" · ") : cutName(drop || probe.to.role);
  return { kind: "to", text: act.hold?.length ? `${end} · ${heldFor(act.hold, "drag")}` : end };
}

/**
 * The verdict for `act` on what the helper found there. `agent` is who acts: it is part of the yes key, so a yes for one
 * agent never serves another. The caller has checked state, lock and snap, and removes a yes key once it was used.
 */
export function judge(act: Act, probe: Probe, yesKeys: Set<string>, agent: Agent): Judged {
  try {
    const verdict = rules(act, probe, yesKeys, agent);
    return "go" in verdict || "refuse" in verdict ? verdict : { ...verdict, name: unsaid(probe) ?? cutName(verdict.name) };
  } catch {
    return { refuse: "helper" }; // the reason is in the verdict; the input is not logged, it may hold typed text
  }
}

/** Why the owner cannot be asked about it: he must be able to read all he allows. Null when he can. */
export function tooLong(act: Act, probe: Probe): string | null {
  if (!(typing(act) || isControl(act)) || Array.from(detailOf(act, probe)?.text ?? "").length <= SHOWN_MAX) return null;
  return `The owner must be able to read what he allows. ${typing(act) ? "Type" : "Give"} at most ${SHOWN_MAX} characters at a time here.`;
}

/** True when a `type` only lacks a text field with the keyboard: one may still be coming, as after a menu item that renames. */
export function missesField(act: Act, probe: Probe, yesKeys: Set<string>, agent: Agent): boolean {
  if (act.verb !== "type") return false;
  try {
    const verdict = rules(act, probe, yesKeys, agent);
    return "unknown" in verdict ? verdict.unknown === "shortcut" : "refuse" in verdict && verdict.what === NO_KEYS_FIELD;
  } catch {
    return false; // `judge` refuses this probe
  }
}

/** True when the verdict of `judge` also stands on what is around the target: an owner's yes, or a vague name read with its context. */
export function leansOnAround(act: Act, probe: Probe, yesKeys: Set<string>, agent: Agent): boolean {
  const lean: Lean = { around: false };
  try {
    rules(act, probe, yesKeys, agent, lean);
    return lean.around;
  } catch {
    return true; // the stricter one; `judge` refuses this probe
  }
}

/** The names of what differs between two probes, never what they hold: it may quote the screen. */
export function differing(a: Probe, b: Probe): string[] {
  const under = (name: string, t?: Target) => Object.entries(t ?? {}).map(([k, v]) => [`${name}.${k}`, v]);
  const flat = ({ hash: _hash, around: _around, crop: _crop, view: _view, target, to, ...own }: Partial<Probe> = {}): Record<string, unknown> =>
    Object.fromEntries([...Object.entries(own), ...under("target", target), ...under("to", to)]);
  const [x, y] = [flat(a), flat(b)];
  const names = Object.keys({ ...x, ...y }).filter((k) => JSON.stringify(x[k]) !== JSON.stringify(y[k]));
  return names.length ? names : [a.hash === b.hash ? "nothing" : "place"];
}
