// The lines of `claude-manager desktop do` as checked steps, or the first bad line. Pure.
import { readClaim } from "./desktop.claim.ts";
import { CLEAR_FORM, EDGES, menuPath } from "./desktop.controls.ts";
import { BAD_FROM, badSteps, BEHIND_ONLY, CLAIMLESS, PLACELESS, READ_PIXEL } from "./desktop.gate.ts";
import { pathToStrokes, svgToPath } from "./desktop.path.ts";
import { READ_FROM_MAX, type Box, type Claim, type Edge, type Hold, type Kind, type Middle, type Named, type Place, type Spot, type Step, type StepAct, type WindowOp, type Zone } from "./desktop.types.ts";

const TEXT_CUT = 160;
const WAIT_MS = 10_000, WAIT_MAX_MS = 60_000, PAUSE_MAX_MS = 5_000, HELD_MAX_MS = 10_000;
const FORMS = {
  app: `app "Safari"`, click: `click "Save"`, double: `double "Notes"`, triple: `triple "Text"`, right: `right "Notes"`, middle: `middle "Link"`, hover: `hover "Help"`,
  fill: `fill "Name" "text"`, type: `type "text"`, key: `key cmd+s`, check: `check "Show pictures"`, uncheck: `uncheck "Show pictures"`,
  select: `select "Notes" "Monday"`, caret: `caret "Notes" before "Monday"`, set: `set "Volume" 40%`, pick: `pick "Colour" "Red"`, menu: `menu "File > Save"`,
  scroll: `scroll "List" 0,300, or scroll "List" to bottom`, drag: `drag "Item" to "Folder"`, draw: `draw "M0 0L10 10" in "Canvas"`, wait: `wait "Done"`,
  window: `window "Letter" left`, file: `file "~/Pictures/a.png"`, read: `read "Notes"`, clear: "clear notifications",
};
type Verb = keyof typeof FORMS;
/** What follows these may be the owner's text or a secret: no message quotes it. */
const TAKES: Partial<Record<Verb, string>> = {
  type: "one text", fill: "one target and one text", select: "one target and one text, or two with to between them", caret: "one target, before or after, and one text",
  set: "one target and one value", pick: "one target and its rows", menu: "one path", file: "one path",
};
/** They need the pointer or the front. */
const FRONT_VERBS = new Set<string>(["app", "double", "triple", "middle", "hover", "drag", "draw", "file"] satisfies Verb[]);
const KINDS = new Set<string>(["button", "link", "field", "checkbox", "radio", "menu", "tab", "row", "image", "text"] satisfies Kind[]);
const HOLDS = new Set<string>(["shift", "alt", "cmd", "ctrl"] satisfies Hold[]);
const ZONES = new Set<string>(["menubar", "dock", "desktop", "notifications"] satisfies Zone[]);
/** What `window` does without numbers; `front` is no act but a place to go to. */
const PLAIN_OPS = new Set<string>(["fill", "left", "right", "min", "full", "close"] satisfies WindowOp[]);
const WINDOW_WORDS = new Set([...PLAIN_OPS, "front", "move", "size"]);
const WINDOW_FORM = `window takes front, move 0,40, size 900x700, fill, left, right, min, full or close. Another window than the one at work goes first, in quotes: ${FORMS.window}`;
const PLACE_FORM = `After in comes a window's title in quotes, menubar, dock, desktop or notifications: click "Save" in "Letter"`;
const DROP_FORM = `To drop in the middle of a window, give its title in quotes: drag "a" in "Plans" to window "Letter"`;
const AS_FORM = `as goes last, once, with its words in quotes: click 412,96 as "send: to Rina: 7 am works". A name or text that is the word as needs quotes.`;
const FLAGS: Record<string, string> = { "--hold": "--hold shift", "--for": "--for 30s", "--pause": "--pause 1s", "--from": "--from 20000" };
const TIME = /^(\d+(?:\.\d+)?)(ms|s)$/;
// The dot and what follows it are one group: two runs of digits side by side take quadratic time on a long word.
const TWO_NUMBERS = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+),[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

/** at: the word begins with an @ outside quotes. */
type Word = { v: string; quoted: boolean; at: boolean };
type Options = { snap?: string; behind?: string; readSvg: (path: string) => string };
type Parsed = Step extends infer S ? S extends Step ? Omit<S, "line" | "text"> : never : never;

const WORD = /[ \t]*(?:((?:"(?:\\.|[^"\\])*"|'[^']*'|[^ \t"'])+)|(["']))/y;
const PART = /"((?:\\.|[^"\\])*)"|'([^']*)'|([^"']+)/g;
const ESCAPES: Record<string, string> = { '"': '"', "\\": "\\", n: "\n", t: "\t" };

function words(line: string): Word[] {
  const found: Word[] = [];
  WORD.lastIndex = 0;
  for (let m = WORD.exec(line); m; m = WORD.exec(line)) {
    if (m[2]) throw new Error("A quote is not closed. Write a line break inside a text as \\n.");
    let v = "", quoted = false;
    for (const [, double, single, bare] of m[1]!.matchAll(PART)) {
      quoted ||= bare === undefined;
      v += bare ?? single ?? double!.replace(/\\(["\\nt])/g, (_, c: string) => ESCAPES[c]!);
    }
    found.push({ v, quoted, at: m[1]!.startsWith("@") });
  }
  return found;
}

/** The words of one line, taken from the left; --hold, --for and --pause may stand anywhere after the verb. */
function reader(all: Word[], o: Options) {
  const flags = new Map<string, string>();
  const rest: Word[] = [];
  for (let i = 1; i < all.length; i++) {
    const word = all[i]!;
    // --from is a flag of read only: elsewhere it stays the word it was.
    if (word.quoted || !Object.hasOwn(FLAGS, word.v) || (word.v === "--from" && all[0]!.v !== "read")) { rest.push(word); continue; }
    const value = all[++i];
    if (!value) throw new Error(`${word.v} needs a value: ${FLAGS[word.v]}`);
    if (flags.has(word.v)) throw new Error(`${word.v} is there twice.`);
    flags.set(word.v, value.v);
  }
  // Taken before the verb reads its words: pick takes as many as there are.
  const isAs = (word?: Word) => word?.v === "as" && !word.quoted;
  const claim: Claim | undefined = isAs(rest.at(-2)) && rest.at(-1)!.quoted ? readClaim(rest.splice(-2)[1]!.v) : undefined;
  if (rest.some(isAs)) throw new Error(AS_FORM);
  let used = 0;
  const verb = all[0]!.v as Verb;
  const form = `${verb} needs more: ${FORMS[verb]}`;
  const peek = () => rest[used];
  const next = (missing = form): Word => {
    const word = rest[used];
    if (!word) throw new Error(missing);
    used++;
    return word;
  };
  const bare = (value: string) => {
    const found = peek()?.v === value && !peek()!.quoted;
    if (found) used++;
    return found;
  };
  const flag = (name: string) => {
    const value = flags.get(name);
    flags.delete(name);
    return value;
  };
  const end = () => {
    if (flags.has("--hold")) throw new Error("--hold works on click, double, triple, drag and scroll only.");
    if (flags.has("--for")) throw new Error("--for works on wait for a name, click and key only.");
    if (flags.has("--pause")) throw new Error("--pause works on drag only.");
    if (!peek()) return;
    const where = TAKES[verb] ? `: ${verb} takes ${TAKES[verb]}` : ` after "${all[all.indexOf(peek()!) - 1]!.v}"`;
    throw new Error(`Too much on this line${where}. Put a text with spaces in quotes.`);
  };
  return { verb, form, claim, snap: o.snap, behind: o.behind, readSvg: o.readSvg, peek, next, bare, flag, end };
}
type Reader = ReturnType<typeof reader>;

function named(name: string): Named {
  if (!name) throw new Error("The name is empty.");
  const start = name.replace(/(…|\.\.\.)$/, "");
  return start === name || /^[.…]+$/.test(name) ? { name } : { name: start, starts: true };
}

/** #2 after a name or text: the second one. */
function numbered(r: Reader): number | undefined {
  const count = r.peek();
  const nth = count && !count.quoted && /^#\d+$/.test(count.v) ? Number(r.next().v.slice(1)) : undefined;
  if (nth === 0) throw new Error("#n counts from 1.");
  return nth;
}

const windowOf = (title: string, nth?: number): Place => {
  const { name, starts } = named(title);
  return { at: "window", title: name, ...(starts && { starts }), ...(nth && { nth }) };
};

/** What comes after `in`. A title needs its quotes: without them the rest of a text would be taken for one. */
function placeAfter(r: Reader): Place {
  const word = r.next(PLACE_FORM);
  if (word.quoted) return windowOf(word.v, numbered(r));
  if (!ZONES.has(word.v)) throw new Error(PLACE_FORM);
  return { at: word.v as Zone };
}

const writeName = ({ name, kind, nth, starts }: Named) => [kind, JSON.stringify(starts ? `${name}…` : name), nth && `#${nth}`].filter(Boolean).join(" ");

/** A `read` step as a line again, to go on at `from`: with the same target and place. */
export function writeRead({ at, place }: Extract<Step, { do: "read" }>, from: number): string {
  const target = !at || "px" in at ? "" : ` ${"name" in at ? writeName(at) : at.ref}`;
  const where = !place ? "" : place.at === "window" ? ` in ${writeName({ name: place.title, nth: place.nth, starts: place.starts })}` : ` in ${place.at}`;
  return `read${target} --from ${from}${where}`;
}

/** The place of `see --in`, where the shell has taken the quotes: dock, Letter, Letter #2, Budget…, or once more in quotes. */
export function readPlace(text: string): Place {
  const written = text.trim();
  if (ZONES.has(written)) return { at: written as Zone };
  if (/^["']/.test(written)) {
    const r = reader(words(`in ${written}`), { readSvg: () => "" });
    const place = placeAfter(r);
    r.end();
    if (r.claim) throw new Error(CLAIMLESS);
    return place;
  }
  const [, title, nth] = /^(.*?)(?: #(\d+))?$/s.exec(written)!;
  if (nth !== undefined && Number(nth) === 0) throw new Error("#n counts from 1.");
  return windowOf(title!, nth === undefined ? undefined : Number(nth));
}

function target(r: Reader, missing = r.form): Spot {
  let word = r.next(missing);
  let kind: Kind | undefined;
  if (!word.quoted && KINDS.has(word.v)) {
    kind = word.v as Kind;
    const unnamed = `Name what to press after "${kind}"; to use the word itself as a name, put it in quotes.`;
    word = r.next(unnamed);
    if (!word.quoted && KINDS.has(word.v)) throw new Error(unnamed);
  }
  const nth = numbered(r);
  if (!word.quoted && /^\d+(,\d+)?$/.test(word.v)) {
    if (r.behind !== undefined && word.v.includes(",")) throw new Error(BEHIND_ONLY);
    // After these the word may be the text, sent without a target.
    const [it, named] = TAKES[r.verb] ? ["The target", "something named so, put it in quotes"] : [word.v, `something named ${word.v} write "${word.v}"`];
    if (kind || nth) throw new Error(`A kind or #n does not go with ${it}; for ${named}.`);
    return place(word.v, r.snap, it, named);
  }
  if (!word.quoted && TWO_NUMBERS.test(word.v)) throw new Error("A pixel is two whole numbers from 0, such as 300,200.");
  return { ...named(word.v), ...(kind && { kind }), ...(nth && { nth }) };
}

/** `it` and `named`: how the messages call the word and say to use it as a name. */
function place(word: string, snap: string | undefined, it: string, named: string): Spot {
  const [x, y] = word.split(",").map(Number) as [number, number?];
  const what = y === undefined ? "an element number" : "a pixel";
  if (!snap) throw new Error(`${it} is ${what} and needs --snap <id>. For ${named}.`);
  if (!Number.isSafeInteger(x) || (y !== undefined && !Number.isSafeInteger(y))) throw new Error(`${it.slice(0, 20)} is too large.`);
  return y === undefined ? { ref: x } : { px: [x, y] };
}

function hold(value: string | undefined): { hold?: Hold[] } {
  if (value === undefined) return {};
  const keys = value.split("+");
  if (!keys.every((k) => HOLDS.has(k)) || new Set(keys).size !== keys.length) throw new Error("--hold takes shift, alt, cmd or ctrl, each once: --hold shift+cmd");
  return { hold: keys as Hold[] };
}

function milliseconds(word: string, max: number): number {
  const found = TIME.exec(word);
  const ms = found ? Math.round(Number(found[1]) * (found[2] === "s" ? 1000 : 1)) : 0;
  if (!(ms > 0 && ms <= max)) throw new Error(`"${word.slice(0, 20)}" is not a time above 0 and at most ${max / 1000}s, such as 500ms or 2s.`);
  return ms;
}

function wait(r: Reader): Parsed {
  const gone = r.bare("gone");
  const first = r.peek();
  // A word that begins like a number is a time, never a name: "1m" must not become a wait for "1m".
  if (first && !first.quoted && /^[\d.]/.test(first.v)) {
    if (gone || !TIME.test(first.v)) throw new Error("Write a time as 500ms or 2s, or the name in quotes.");
    return { do: "pause", ms: milliseconds(r.next().v, PAUSE_MAX_MS) };
  }
  const spot = target(r) as Named; // numbers and pixels begin with a digit and ended above
  const limit = r.flag("--for");
  return { do: "wait", for: spot, gone, ms: limit === undefined ? WAIT_MS : milliseconds(limit, WAIT_MAX_MS) };
}

function source(r: Reader): { path: string; viewBox?: Box } {
  const word = r.next();
  if (!word.at) return { path: word.v };
  const file = word.v.slice(1);
  if (!/\.svg$/i.test(file)) throw new Error("Give an .svg file, or the path itself in quotes.");
  const read = svgToPath(r.readSvg(file));
  if (!read.ok) throw new Error(read.error);
  return { path: read.path, ...(read.viewBox && { viewBox: read.viewBox }) };
}

function box(word: string): Box {
  const parts = word.split(",");
  const found = parts.map(Number);
  if (parts.length !== 4 || !parts.every((p) => /^\d+(\.\d+)?$/.test(p)) || !found.every(Number.isFinite) || !(found[2]! > 0 && found[3]! > 0))
    throw new Error("at needs x,y,w,h in pixels, such as at 10,20,300,200");
  return found as Box;
}

function draw(r: Reader): Parsed {
  const drawing = source(r);
  const where: { in?: Spot; box?: Box } = {};
  if (r.bare("in")) where.in = target(r);
  else {
    if (r.bare("at")) where.box = box(r.next().v);
    if (!r.snap) {
      r.end();
      throw new Error(`draw without "in" counts in pixels and needs --snap <id>.`);
    }
  }
  const trial = pathToStrokes(drawing.path, { box: [0, 0, 100, 100], viewBox: drawing.viewBox, margin: 0.04, flat: 0.1, gap: 4 });
  if (!trial.ok) throw new Error(trial.error);
  return { do: "draw", ...drawing, ...where };
}

const act = (a: StepAct, set?: boolean): Parsed => ({ do: "act", act: a, ...(set !== undefined && { set }) });

function text(r: Reader, emptyToo = false): string {
  const { v } = r.next();
  if (!v && !emptyToo) throw new Error(r.form);
  return v;
}

function select(r: Reader): Parsed {
  const at = target(r), found = text(r), nth = numbered(r);
  const end = r.bare("to") ? text(r) : undefined;
  return act({ verb: "select", at, text: found, ...(end !== undefined && { end }), ...(nth && { nth }), mode: "mark" });
}

function caret(r: Reader): Parsed {
  const at = target(r);
  const mode = r.bare("before") ? "before" : r.bare("after") ? "after" : null;
  if (!mode) throw new Error(`caret needs before or after: ${r.form.slice(r.form.indexOf(": ") + 2)}`);
  const found = text(r), nth = numbered(r);
  return act({ verb: "select", at, text: found, ...(nth && { nth }), mode });
}

function pick(r: Reader): Parsed {
  const atPlace = () => r.peek()?.v === "in" && !r.peek()!.quoted;
  const at = target(r);
  if (atPlace()) throw new Error(r.form);
  const rows = [text(r)];
  while (r.peek() && !atPlace()) rows.push(text(r));
  return act({ verb: "pick", at, rows });
}

/** A flag that says a time, as the field it fills; nothing when it is not there. */
function timed<F extends string>(r: Reader, name: string, field: F, max: number): Partial<Record<F, number>> {
  const value = r.flag(name);
  return (value === undefined ? {} : { [field]: milliseconds(value, max) }) as Partial<Record<F, number>>;
}

function key(r: Reader): Parsed {
  const keys = text(r), word = r.peek();
  const times = word && !word.quoted && /^x\d+$/.test(word.v) ? Number(r.next().v.slice(1)) : undefined;
  return act({ verb: "key", keys, ...(times !== undefined && { times }), ...timed(r, "--for", "ms", HELD_MAX_MS) });
}

function scroll(r: Reader): Parsed {
  const at = target(r), held = hold(r.flag("--hold"));
  if (!r.bare("to")) {
    const by = /^(-?\d+),(-?\d+)$/.exec(r.next().v);
    const dx = Number(by?.[1]), dy = Number(by?.[2]);
    if (!Number.isSafeInteger(dx) || !Number.isSafeInteger(dy)) throw new Error(r.form);
    return act({ verb: "scroll", at, dx, dy, ...held });
  }
  const word = r.peek();
  if (!word) throw new Error(r.form);
  if (!word.quoted && EDGES.has(word.v)) return act({ verb: "scroll", at, edge: r.next().v as Edge, ...held });
  if (!word.quoted && /^[\d.,+-]+$/.test(word.v)) throw new Error("After to comes top, bottom, left, right or a name; put a number as a name in quotes.");
  return act({ verb: "scroll", at, until: target(r) as Named, ...held });
}

function window(r: Reader): Parsed {
  const first = r.next(WINDOW_FORM);
  const place = first.quoted ? { place: windowOf(first.v, numbered(r)) } : {};
  const word = first.quoted ? r.next(WINDOW_FORM) : first;
  if (word.quoted || !WINDOW_WORDS.has(word.v)) throw new Error(WINDOW_FORM);
  if (word.v === "front") return { do: "front", ...place };
  if (PLAIN_OPS.has(word.v)) return { ...act({ verb: "window", op: word.v as WindowOp }), ...place };
  const isMove = word.v === "move";
  const [, a, b] = (isMove ? /^(-?\d+),(-?\d+)$/ : /^(\d+)x(\d+)$/).exec(r.next(WINDOW_FORM).v) ?? [];
  if (a === undefined) throw new Error(isMove ? "move takes the place of the top left corner as x,y: window move 0,40" : "size takes width and height as WxH: window size 900x700");
  return { ...act(isMove ? { verb: "window", op: "move", x: Number(a), y: Number(b) } : { verb: "window", op: "size", w: Number(a), h: Number(b) }), ...place };
}

/** From here to there; with a place for one end the other end needs its own. */
function drag(r: Reader): Parsed {
  const two = `drag needs two targets: ${FORMS.drag}`;
  const at = target(r, two);
  const start = r.bare("in") ? placeAfter(r) : undefined;
  if (!r.bare("to")) throw new Error(two);
  const window = !!start && r.bare("window");
  let end: Place | undefined = window ? windowOf(titleOf(r), numbered(r)) : start && r.bare("desktop") ? { at: "desktop" } : undefined;
  const to: Spot | Middle = end ? { middle: true } : target(r, two);
  const how = { ...timed(r, "--pause", "pauseMs", PAUSE_MAX_MS), ...hold(r.flag("--hold")) };
  if (!start) {
    if ("name" in at !== "name" in to) throw new Error("drag needs both targets by name, or both as number or pixel.");
    return act({ verb: "drag", at, to, ...how });
  }
  if (!end) {
    if (!r.bare("in")) throw new Error(`Say where the drag ends too: … to "b" in "Letter".`);
    end = placeAfter(r);
    if (JSON.stringify(end) === JSON.stringify(start)) end = undefined;
  }
  r.end();
  return { ...act({ verb: "drag", at, to, ...how }), place: start, ...(end && { end }) };
}

function titleOf(r: Reader): string {
  const word = r.next(DROP_FORM);
  if (!word.quoted) throw new Error(DROP_FORM);
  return word.v;
}

function read(r: Reader): Parsed {
  const word = r.peek();
  const at = word && !(word.v === "in" && !word.quoted) ? target(r) : undefined;
  if (at && "px" in at) throw new Error(READ_PIXEL);
  const written = r.flag("--from");
  const from = written === undefined ? undefined : Number(written);
  if (written !== undefined && !(/^\d+$/.test(written) && from! <= READ_FROM_MAX)) throw new Error(BAD_FROM);
  return { do: "read", ...(at && { at }), ...(from !== undefined && { from }) };
}

function step(r: Reader): Parsed {
  const click = (button: "left" | "right" | "middle", count: 1 | 2 | 3, set?: boolean, held?: string, ms?: { ms?: number }) =>
    act({ verb: "click", at: target(r), button, count, ...ms, ...hold(held) }, set);
  switch (r.verb) {
    case "app": return { do: "app", name: text(r) };
    case "click": return click("left", 1, undefined, r.flag("--hold"), timed(r, "--for", "ms", HELD_MAX_MS));
    case "double": return click("left", 2, undefined, r.flag("--hold"));
    case "triple": return click("left", 3, undefined, r.flag("--hold"));
    case "right": return click("right", 1);
    case "middle": return click("middle", 1);
    case "check": return click("left", 1, true);
    case "uncheck": return click("left", 1, false);
    case "hover": return act({ verb: "hover", at: target(r) });
    case "fill": return act({ verb: "fill", at: target(r), text: text(r, true) });
    case "type": return act({ verb: "type", text: text(r) });
    case "key": return key(r);
    case "select": return select(r);
    case "caret": return caret(r);
    case "set": return act({ verb: "set", at: target(r), value: text(r) });
    case "pick": return pick(r);
    case "menu": return act({ verb: "choose", path: menuPath(text(r)) });
    case "scroll": return scroll(r);
    case "drag": return drag(r);
    case "draw": return draw(r);
    case "wait": return wait(r);
    case "window": return window(r);
    case "file": return act({ verb: "file", path: text(r) });
    case "read": return read(r);
    case "clear":
      if (!r.bare("notifications") || r.peek() || r.claim) throw new Error(CLEAR_FORM);
      return act({ verb: "clear" });
  }
}

function parseLine(line: string, o: Options): Parsed {
  const all = words(line);
  const verb = all[0]!.v;
  if (!Object.hasOwn(FORMS, verb)) {
    // A line that lost a space holds the text of such a step in its first word: only a plain word is quoted.
    const plain = !all[0]!.quoted && /^[a-z]{1,12}$/i.test(verb) && !Object.keys(TAKES).some((v) => verb.length > v.length && verb.toLowerCase().startsWith(v));
    throw new Error(`Unknown step${plain ? ` "${verb}"` : ""}. Steps are: ${Object.keys(FORMS).join(", ")}.`);
  }
  if (o.behind !== undefined && FRONT_VERBS.has(verb)) throw new Error(BEHIND_ONLY);
  const r = reader(all, o);
  const parsed = step(r);
  const place = r.bare("in") ? placeAfter(r) : undefined;
  r.end();
  const claim = r.claim && { claim: r.claim };
  if (!place) return { ...parsed, ...claim };
  if (parsed.do === "app" || parsed.do === "pause" || verb === "menu" || verb === "window") throw new Error(PLACELESS);
  return { ...parsed, place, ...claim };
}

export function parseSteps(input: string, o: Options): { ok: true; steps: Step[] } | { ok: false; line: number; error: string } {
  const steps: Step[] = [];
  for (const [i, raw] of input.split("\n").entries()) {
    const line = raw.replace(/\r$/, "");
    if (/^[ \t]*(#|$)/.test(line)) continue;
    const trimmed = line.trim();
    const shown = trimmed.length > TEXT_CUT ? `${trimmed.slice(0, TEXT_CUT - 1)}…` : trimmed;
    try {
      steps.push({ line: i + 1, text: shown, ...parseLine(line, o) } as Step);
    } catch (e) {
      // Also what readSvg throws: its message is the answer for this line.
      return { ok: false, line: i + 1, error: e instanceof Error ? e.message : String(e) };
    }
  }
  if (!steps.length) return { ok: false, line: 0, error: "There is no step." };
  const bad = badSteps(steps, o.snap, o.behind);
  return bad ? { ok: false, line: bad.line, error: bad.what } : { ok: true, steps };
}
