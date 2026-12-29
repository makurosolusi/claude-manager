import { HelperError } from "../desktop/desktop.client.ts";
import { aboutOf, isOwnPage, isPlainClick, isMenuClick, isZone, neverApp, NEWLINE_RE, parseKeys } from "../desktop/desktop.gate.ts";
import { cut } from "../desktop/desktop.look.ts";
import type { Act, NearBy, On, Opens, Place, Probe, ScreenView, Step, Zone } from "../desktop/desktop.types.ts";
import { tidy } from "../desktop/desktop.words.ts";
import { DOCK_ID, inSpotlight, isDockIcon, isMenuBarIcon, isSwitchKey, unsaid } from "../desktop/desktop.zones.ts";
import { plainName } from "./desktop.apps.ts";
import { refusal, type Refusal } from "./desktop.say.ts";
import type { Front, Near, StepHost, Stopped, Turn } from "./desktop.step.ts";

// The places of a step besides the window in front (docs/plans/desktop-parity-build-t2081.md, "Decided for piece 3"): asks the helper for
// one, says what is wrong with it, and tells what an action there may bring to the front. A title is said to the agent only, never logged.

/** A window that a step before opened may need a moment. */
const PLACE_WAIT_MS = 2_500, PLACE_POLL_MS = 100;
const TITLE_CUT = 100, ASKED_CUT = 300;

/** What a refused place reads as, and what a zone is called on the page. */
const ZONE_TEXT: Record<Zone, string> = { menubar: "in the menu bar", dock: "in the Dock", desktop: "on the desktop", notifications: "among the notifications" };
export const ZONE_NAME: Record<Zone, string> = { menubar: "macOS", dock: "Dock", desktop: "Finder", notifications: "Notification Center" };

const titled = (title: string): string => JSON.stringify(cut(tidy(title), TITLE_CUT));
const wordsOf = (place: Extract<Place, { at: "window" }>): string => `${titled(`${place.title}${place.starts ? "…" : ""}`)}${place.nth ? ` #${place.nth}` : ""}`;

/** Agents may not touch it, whatever the helper says. */
export const isNeverWindow = (w: { bundleId: string; app: string; title: string }): boolean => neverApp(w.bundleId, w.app) || isOwnPage(w);

function severalText(place: Extract<Place, { at: "window" }>, near: NearBy[]): string {
  const name = titled(place.title);
  const rows = near.map((w, i) => `${w.nth ?? i + 1}. ${[titled(w.name), w.app && tidy(w.app), w.at, w.size].filter(Boolean).join(", ")}`);
  const list = rows.length ? `: ${rows.join("; ")}` : "";
  return `More than one window fits ${name}${list}. Say in ${name} #2, or move one with window ${name} #2 right.`;
}

function awayText(place: Extract<Place, { at: "window" }>, behind: boolean): string {
  const title = wordsOf(place);
  const what = `The window ${title} is minimised, hidden or on another desktop.`;
  return behind ? `${what} From behind it cannot be brought back.` : `${what} If the task needs it, bring it back with the step: window ${title} front`;
}

export interface Found { on: On; front: Front }
export interface PlaceAsk {
  raise: boolean;
  /** Also a window that is minimised, hidden or on another desktop. */
  back?: true;
  /** Why the turn may not go on now. */
  ended(): Refusal | null;
  sleep(ms: number): Promise<void>;
}

/** Asks the helper for a place. A window that is not there yet is waited for a moment. */
export async function askPlace(host: StepHost, turn: Turn, place: Place, { raise, back, ended, sleep }: PlaceAsk): Promise<Found | Stopped> {
  const { behind } = turn;
  const missing = (): Stopped => ({ why: { ...refusal("not-found"), message: place.at === "window" ? `There is no window ${wordsOf(place)}, and no running program of that name with exactly one window.` : `There is nothing ${ZONE_TEXT[place.at]} now.` } });
  for (const until = host.deps.now() + PLACE_WAIT_MS; ; ) {
    let err: unknown;
    try {
      const got = await host.request<Found>("place", { place, raise, ...(back ? { back } : {}), ...(typeof behind === "object" ? { behind: { pid: behind.pid } } : {}) });
      const no = ended();
      if (no) return { why: no };
      if (!isZone(place.at) && isNeverWindow(got.front)) {
        host.deps.audit({ verb: "app", decision: "deny", agent: turn.agent, app: got.front.app, place: "window", note: "never" });
        return missing(); // the agent does not even read that it is there
      }
      if (typeof behind === "object" && got.front.pid !== behind.pid) return missing();
      return got;
    } catch (e) {
      err = e;
    }
    const no = ended();
    if (no) return { why: no };
    const code = err instanceof HelperError ? err.code : "helper";
    if (code === "not-found") {
      if (host.deps.now() >= until) return missing();
      await sleep(PLACE_POLL_MS);
      continue;
    }
    if (place.at === "window" && code === "ambiguous") {
      const near: Near = ((err as HelperError).near ?? []).filter((w) => !isNeverWindow({ bundleId: w.bundleId ?? "", app: w.app ?? "", title: w.name }));
      return { why: { ...refusal(code), message: severalText(place, near) }, ...(near.length ? { near } : {}) };
    }
    if (place.at === "window" && code === "away") return { why: { ...refusal(code), message: awayText(place, behind !== undefined), elsewhere: true } };
    // The helper's own sentence may hold a title, and `failed` writes it down.
    return { why: host.failed("place", code === "helper" && (err as HelperError).answered ? new HelperError(code, "the place could not be reached", undefined, { answered: true }) : err, turn) };
  }
}

/** The zone a step without a place works in: its number or pixel belongs to a look at one. */
export function zoneOf(step: Step, on: On | undefined): Zone | null {
  if (step.place) return isZone(step.place.at) ? step.place.at : null;
  const at = step.do === "read" ? step.at : step.do === "act" && "at" in step.act ? step.act.at : undefined;
  return !on || !isZone(on.at) || !at || "name" in at ? null : on.at;
}

/** A name that is not in such a place, in words that say where to look. */
export const missingIn = (zone: Zone): string => `Nothing with that name is ${ZONE_TEXT[zone]}. \`desktop see --in ${zone}\` shows what is there.`;

/** The program that gets an action: the panel with the keys, or the one in front. */
export const actedIn = (probe: Probe): string => (probe.owner ?? probe).app;

/** What the page shows of an action: never a window's title, a file's path or the text of a notification. */
export const shownName = (act: Act, probe: Probe): string =>
  act.verb === "window" || act.verb === "file" || unsaid(probe) !== undefined ? "" : aboutOf(act, probe.target) || (act.verb === "key" ? act.keys : "");

/** Whether a text holds a path or a part of this one, not merely inside another word: every temporary folder lies in one called "T". */
export function mayQuote(text: string, path: string): boolean {
  const flat = (s: string) => s.normalize("NFC").toLowerCase(), said = flat(text);
  const isSaid = (part: string) => new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}])${flat(part).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\p{L}\p{M}\p{N}])`, "u").test(said);
  return text.includes("/") || path.split("/").some((part) => !!part.trim() && part !== "~" && isSaid(part));
}

/** What the server knows of a probe and the helper does not say: where it looked, and the program of an icon without a name. */
export function located(turn: Turn, probe: Probe): Probe {
  const { target } = probe;
  const where = turn.on && isZone(turn.on.at) ? turn.on.at : turn.behind === undefined ? undefined : "behind";
  const nameless = where === "menubar" && isMenuBarIcon(target) && !tidy(target.name);
  return { ...probe, ...(where ? { where } : {}), ...(nameless ? { target: { ...target, name: probe.app } } : {}) };
}

/** What may be in front after an action that went out: the program it opens, or whatever comes. Undefined: the same as before. */
export type Comes = { opens: Opens } | "any";

const ACTS: ReadonlySet<Act["verb"]> = new Set<Act["verb"]>(["click", "pick", "key", "fill", "type"]);
export function comesAfter(act: Act, probe: Probe): Comes | undefined {
  const { where, opens } = probe;
  if (where === "behind" || !ACTS.has(act.verb)) return undefined;
  if (isSwitchKey(act)) return "any";
  const enters = act.verb === "key" ? parseKeys(act.keys)?.key === "enter" : (act.verb === "type" || act.verb === "fill") && NEWLINE_RE.test(act.text);
  const clicks = act.verb === "pick" || (act.verb === "click" && !isMenuClick(act));
  if (!enters && !clicks) return undefined;
  const known = opens?.kind === "program" || opens?.kind === "folder" ? { opens } : "any" as const;
  if (inSpotlight(probe)) return enters || opens ? known : undefined;
  if (where === undefined) return undefined;
  return probe.bundleId.toLowerCase() === DOCK_ID && isDockIcon(probe.target) && act.verb === "click" && isPlainClick(act) ? known : "any";
}

export const isIt = (front: Front, bundleId: string | undefined, app: string | undefined): boolean =>
  bundleId ? front.bundleId.toLowerCase() === bundleId.toLowerCase() : app !== undefined && plainName(front.app) === plainName(app);

/** The question a window asks before it closes or takes a file, for the agent alone; undefined when there is none or it cannot be read. */
export function askedText(asks: unknown): string | undefined {
  const { text, buttons } = (asks ?? {}) as { text?: unknown; buttons?: unknown };
  if (typeof text !== "string" || !Array.isArray(buttons)) return undefined;
  const names = buttons.filter((b): b is string => typeof b === "string").map(titled);
  return `it asks ${JSON.stringify(cut(tidy(text), ASKED_CUT))}${names.length ? `, with the buttons ${names.join(", ")}` : ""}`;
}

const isRect = (r: unknown): boolean => !!r && typeof r === "object" && ["x", "y", "w", "h"].every((k) => Number.isFinite((r as Record<string, unknown>)[k]));

/** The whole screen without what agents may not see; null when the answer cannot be read. What the helper sent by mistake is counted as left out. */
export function visible(got: ScreenView): ScreenView | null {
  if (!Array.isArray(got?.displays) || !Array.isArray(got.windows) || !Number.isInteger(got.leftOut) || got.leftOut < 0 || !got.displays.every((d) => isRect(d?.frame))) return null;
  const windows = got.windows.filter((w) => typeof w?.app === "string" && typeof w.bundleId === "string" && typeof w.title === "string" && isRect(w.frame) && !isNeverWindow(w));
  return { displays: got.displays, windows, leftOut: got.leftOut + got.windows.length - windows.length };
}
