// The acts on text and controls (set, select, pick, choose): what they may hold, and which helper and server know them and the
// newer pointer and key fields. Pure.
import { type Act, type Edge, type Needs, SPEAKS, SPEAKS_CLEAR, type Step, TEXT_MAX } from "./desktop.types.ts";
import { tidy } from "./desktop.words.ts";
import { DESKTOP_NAME } from "./desktop.name.ts";

export const OLD_DASHBOARD = "The dashboard is older than this command. Update claude-manager. Nothing was done.";
export const OLD_HELPER = `The ${DESKTOP_NAME} helper is older than this command. Update it in Settings. Nothing was done.`;

export const CLEAR_FORM = "This step closes all notifications and stands alone on its line, without in or as: clear notifications";

const CONTROLS = ["set", "select", "pick", "choose"] as const;
type Control = Extract<Act, { verb: (typeof CONTROLS)[number] }>;
export const isControl = <T extends { verb?: unknown }>(act: T): act is T & { verb: Control["verb"] } => (CONTROLS as readonly unknown[]).includes(act.verb);

export const EDGES: ReadonlySet<string> = new Set<string>(["top", "bottom", "left", "right"] satisfies Edge[]);

/** Whether a helper or server that speaks only 1 does not know this act, or one of its fields or values. */
export function isNewAct(act: { verb?: unknown; [field: string]: unknown }): boolean {
  if (isControl(act) || act.verb === "window" || act.verb === "file" || act.verb === "clear") return true;
  const { verb, button, count, ms, hold, pauseMs, times, edge, until } = act;
  const given = (...fields: unknown[]) => fields.some((f) => f !== undefined);
  const ctrl = Array.isArray(hold) && hold.includes("ctrl");
  if (verb === "click") return button === "middle" || count === 3 || given(ms) || ctrl;
  if (verb === "drag") return given(pauseMs) || ctrl;
  if (verb === "scroll") return given(edge, until, hold);
  return verb === "key" && given(times, ms);
}
const isNew = (step: Step | Needs): boolean => step.do === "needs" || step.do === "front" || step.do === "read" || step.place !== undefined || (step.do === "act" && isNewAct(step.act));
/** Whether a helper that speaks only 1 cannot do this list. Read from the steps too: what a caller says about them is not trusted. */
export const needsNew = (steps: (Step | Needs)[]): boolean => steps.some(isNew);
/** What a helper and a server must speak for these acts, once one of them is new. */
export const speaksFor = (...acts: { verb?: unknown }[]): number => (acts.some((a) => a.verb === "clear") ? SPEAKS_CLEAR : SPEAKS);
/** The same for a list. */
export const listSpeaks = (steps: (Step | Needs)[]): number => speaksFor(...steps.flatMap((s) => (s.do === "act" ? [s.act] : [])));
/** The list as it is sent: with `needs` first only when it uses something an older server does not know. */
export const withNeeds = (steps: Step[]): (Step | Needs)[] => (needsNew(steps) ? [{ line: 1, text: "", do: "needs", v: listSpeaks(steps) }, ...steps] : steps);
export const withoutNeeds = (steps: (Step | Needs)[]): Step[] => steps.filter((s): s is Step => s.do !== "needs");

const ROWS_MAX = 50, PATH_MIN = 2, PATH_MAX = 6, NAME_MAX = 200, NTH_MAX = 999, NUMBER_MAX = 30;
const BAD_VALUE = 'set takes a number, a percentage from 0% to 100%, a date as 2026-12-31, a time as 14:30, or both as "2026-12-31 14:30".';
const BAD_ROWS = `pick takes 1 to ${ROWS_MAX} names of 1 to ${NAME_MAX} characters, none of them twice.`;
const BAD_PATH = `A menu path has ${PATH_MIN} to ${PATH_MAX} parts, none of them empty: "File > Export > PDF…".`;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function isDate(s: string): boolean {
  if (!/^\d{4}-\d\d-\d\d$/.test(s)) return false;
  const day = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(s); // 30 February would become a day in March
}

function isValue(v: unknown): boolean {
  if (typeof v !== "string") return false;
  if (/^-?\d+(?:\.\d+)?$/.test(v)) return v.length <= NUMBER_MAX;
  if (/^\d+(?:\.\d+)?%$/.test(v)) return v.length <= NUMBER_MAX && Number(v.slice(0, -1)) <= 100;
  const [day, time, ...more] = v.split(" ");
  return time === undefined ? isDate(v) || TIME.test(v) : isDate(day!) && TIME.test(time) && !more.length;
}

const areNames = (v: unknown, min: number, max: number): v is string[] =>
  Array.isArray(v) && v.length >= min && v.length <= max && v.every((s) => typeof s === "string" && !!tidy(s) && s.length <= NAME_MAX);
const isText = (v: unknown) => typeof v === "string" && !!v;

/** What is wrong with such an act besides its place; its texts and rows are never quoted. */
export function badControl(act: Record<string, unknown> & { verb: Control["verb"] }): string | null {
  switch (act.verb) {
    case "set": return isValue(act.value) ? null : BAD_VALUE;
    case "pick": return areNames(act.rows, 1, ROWS_MAX) && new Set(act.rows.map(tidy)).size === act.rows.length ? null : BAD_ROWS;
    case "choose": return areNames(act.path, PATH_MIN, PATH_MAX) && !act.path.some((p) => /^[.…\s]+$/.test(p)) ? null : BAD_PATH;
    case "select": {
      const { text, end, nth, mode } = act;
      if (!isText(text) || (end !== undefined && !isText(end))) return "The text to find is empty.";
      if ([text, end].some((s) => Array.from((s ?? "") as string).length > TEXT_MAX)) return `The text is longer than ${TEXT_MAX} characters.`;
      if (nth !== undefined && !(Number.isInteger(nth) && (nth as number) >= 1 && (nth as number) <= NTH_MAX)) return `The number after # is 1 to ${NTH_MAX}.`;
      if (mode !== "mark" && mode !== "before" && mode !== "after") return "The mode is mark, before or after.";
      return end !== undefined && mode !== "mark" ? "An end goes only with marking a text." : null;
    }
  }
}

/** "File > Export > PDF..." as its parts. */
export const menuPath = (written: string): string[] => written.split(" > ").map((p) => p.trim().replace(/\.\.\.$/, "…"));

/** All that such an act asks for, as a yes covers it. */
export function goalOf(act: Control): unknown[] {
  switch (act.verb) {
    case "set": return [act.value];
    case "select": return [act.text, act.end ?? null, act.nth ?? null, act.mode];
    case "pick": return act.rows;
    case "choose": return act.path;
  }
}

/** The Apple menu holds Sleep, Restart and System Settings. A beginning may mean it too. */
export function isAppleMenu(path: string[]): boolean {
  const first = tidy(path[0]!).toLowerCase(); // tidy writes "…" as "..."
  const name = first.replace(/[:*.\s]+$/, "");
  return name === "apple" || (first.endsWith("...") && "apple".startsWith(name));
}
