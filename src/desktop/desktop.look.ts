// What an agent reads of a look at the screen and of a list of steps. Pure.
import { BROWSER_IDS } from "./desktop.gate.ts";
import type { ActResult, Kind, Node, Reason, Rect, RunView, ScreenView, Snap } from "./desktop.types.ts";
import { askedLine, refusalText, SAME_TEXT, SCREEN_DATA_NOTE, someStayed, tidy } from "./desktop.words.ts";

export const NAME_CUT = 100;
const LINE_CUT = 60, LEFT_SHOWN = 10;

const KIND: Record<string, Kind> = {
  AXButton: "button", AXDisclosureTriangle: "button", AXColorWell: "button", AXLink: "link", AXTextField: "field", AXTextArea: "field", AXComboBox: "field",
  AXCheckBox: "checkbox", AXSwitch: "checkbox", AXRadioButton: "radio", AXMenuItem: "menu", AXMenuBarItem: "menu", AXMenuButton: "menu", AXPopUpButton: "menu",
  AXTab: "tab", AXRow: "row", AXCell: "row", AXImage: "image", AXStaticText: "text", AXHeading: "text",
};

export function cut(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : s;
}

/** A text of the screen in quotes. It never starts a line of its own: also the line breaks JSON leaves alone are escaped. */
function quoted(s: string): string {
  if (!tidy(s)) return "(no name)";
  return JSON.stringify(cut(s, NAME_CUT)).replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
/** A sentence that may hold a text of the screen, on one line. */
const sentence = (s: string) => tidy(s.replace(/\p{Cc}/gu, " "));

export function kindOf({ role, subrole }: Node & { subrole?: string }): string {
  if (role === "AXRadioButton" && subrole === "AXTabButton") return "tab";
  // An app writes its own role names: only letters and digits of them are printed.
  return Object.hasOwn(KIND, role) ? KIND[role]! : role.replace(/^AX/, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "") || "element";
}

type View = NonNullable<Snap["view"]>;

function place({ x, y, w, h }: Rect, { frame, px }: View): string {
  const sx = px[0] / frame.w, sy = px[1] / frame.h;
  return `${Math.round((x + w / 2 - frame.x) * sx)},${Math.round((y + h / 2 - frame.y) * sy)} ${Math.round(w * sx)}x${Math.round(h * sy)}`;
}

function nodeLine(n: Node, view: View | undefined): string {
  const state = n.on === undefined ? "" : n.on === null ? "mixed" : n.on ? "on" : "off";
  return [n.ref, kindOf(n), quoted(n.name), state, n.enabled === false && "disabled", n.secure && "password", view && place(n.frame, view)].filter((p) => p !== "" && p !== false && p !== undefined).join(" ");
}

const BROWSER_NOTE = "This is a web browser. For a web page, claude-manager browser is faster and leaves the owner's screen alone; go on here only for what needs this very window.";

/** The window, one line per element. `picture`: the path it was saved to, null without one. An older helper sends no `view`: then no places. */
export function lookText(snap: Snap, picture: string | null): string {
  const shown = [snap.view?.px.join("x"), picture].filter(Boolean).join(" ");
  const head = `snap ${snap.id}  ${cut(sentence(snap.app), NAME_CUT)} ${quoted(snap.title)}${shown && `  picture ${shown}`}`;
  const lines = [SCREEN_DATA_NOTE, snap.view ? `${head} · places are the middle of each element, in pixels of the picture` : head, ...(snap.same ? [SAME_TEXT] : []), ...snap.nodes.map((n) => nodeLine(n, snap.view))];
  if (BROWSER_IDS.has(snap.bundleId?.toLowerCase())) lines.unshift(BROWSER_NOTE);
  return lines.join("\n");
}

const rect = ({ x, y, w, h }: Rect) => `${Math.round(x)},${Math.round(y)} ${Math.round(w)}x${Math.round(h)}`;

/** The whole screen: each display, with the path of its picture as `image`, then one line per window. */
export function screenText({ displays, windows, leftOut }: ScreenView): string {
  const seen = (id: number) => displays.findIndex((d) => d.id === id) + 1;
  return [
    SCREEN_DATA_NOTE,
    "Places are the top left corner and the size, in points of the whole screen, as in: window \"Title\" move x,y",
    ...displays.map((d, i) => `display ${i + 1} ${rect(d.frame)}${d.image ? `  picture ${d.image}` : ""}`),
    ...windows.map((w) => [`window ${quoted(w.title)} ${cut(sentence(w.app), NAME_CUT)} ${rect(w.frame)}`, seen(w.display) && `display ${seen(w.display)}`, w.away && "minimised, hidden or on another desktop"].filter(Boolean).join(" · ")),
    leftOut === 1 ? "1 window was left out because agents may not see it." : `${leftOut} windows were left out because agents may not see them.`,
  ].join("\n");
}

type NotDone = Exclude<ActResult, { ok: true }>;
/** After these the agent does nothing more on the Mac by itself. */
const NO_NEXT: ReadonlySet<Reason> = new Set(["stopped", "denied", "never", "off", "secure"]);

function nextLine(why: NotDone, later: boolean, behind: string | undefined): string[] {
  if ("refused" in why && NO_NEXT.has(why.refused)) return [];
  if ("refused" in why && why.began) return ["Next: that step had begun, so it is not repeated. Check the look, then send what is still needed as a new list."];
  // The dashboard keeps no rest after these two.
  if ("refused" in why && why.refused === "locked") return ["Next: claude-manager desktop wait, then see and send what is still needed as a new list."];
  if ("refused" in why && why.refused === "helper") return [`Next: look with claude-manager desktop see${behind === undefined ? "" : ` --behind "${behind}"`}, then send what is still needed as a new list.`];
  if (later) return ["Next: claude-manager desktop wait && claude-manager desktop do --rest"];
  return ["Next: correct that step and send the rest as a new list, or try it once more with claude-manager desktop do --rest"];
}

function whyText(why: NotDone): string {
  // Not heldText: its "then the same command" would send the whole list again.
  if ("held" in why) return sentence(askedLine(why.held));
  return sentence(why.message || refusalText(why.refused, { typed: why.typed }));
}

const count = (n: number) => n.toLocaleString("en-US");

/** What the reads of a list got, each under its line, the text as it is. */
const readTexts = (run: RunView): string[] => run.done.flatMap(({ line, text, more, again }) => {
  if (text === undefined) return [];
  const head = `Text of line ${line} (${count(text.length)} character${text.length === 1 ? "" : "s"})${text ? ":" : "."}`;
  return [head, ...(text ? [text] : []), ...(more ? [`… ${count(more)} more: ${again}`] : [])];
});

/** How a list ended, without the look. `lines`: the steps as written, by line; `later`: the reason it stopped for passes by itself. */
export function runText(run: RunView, lines: ReadonlyMap<number, string>, later: boolean): string {
  const { stop, left, done, of } = run;
  const seconds = `${(run.ms / 1000).toFixed(1)} s`;
  const at = stop ? left.findIndex((l) => l.line === stop.line) : -1;
  /** Steps before left[0]; a stopped step that is not among `left` is the last of them. */
  const before = of - left.length;
  const firstDone = Math.max(0, before - (stop && at < 0 ? 1 : 0) - done.length);
  const notes = done.flatMap((d, i) => (d.note ? [`Step ${firstDone + i + 1}: ${sentence(d.note)}`] : []));
  // After `do --rest` the count is of the whole list, `done` only what the rest did.
  const head = done.some((d) => someStayed(d.note)) ? "Ran" : "Done"; // every step went out, but not all of what one was to close is closed
  if (!stop) return [`${head}: ${done.length < of ? "the last " : ""}${done.length} of ${of} in ${seconds}.`, ...notes, ...readTexts(run)].join("\n");

  const { why, near = [] } = stop;
  const text = [`Stopped at step ${at < 0 ? before : before + at + 1} of ${of} after ${seconds}: ${lines.get(stop.line) ?? `line ${stop.line} of the list`}`, whyText(why)];
  // The dashboard's own sentence may name them already.
  if (near.some((n) => !text[1]!.includes(tidy(n.name)))) text.push(`There is: ${near.map((n) => `${n.kind} ${quoted(n.name)}`).join(", ")}`);
  // A step that had begun may be done: calling it "not done" would have it sent twice.
  const open = left.map((l, i) => ({ n: before + i + 1, ...l })).filter((l) => !("began" in why && why.began && l.line === stop.line));
  if (open.length) {
    const shown = open.slice(0, LEFT_SHOWN).map((l) => `${l.n} ${cut(l.text, LINE_CUT)}`);
    if (open.length > LEFT_SHOWN) shown.push(`and ${open.length - LEFT_SHOWN} more`);
    text.push(`Not done: ${shown.join(" · ")}`);
  }
  return [...text, ...notes, ...nextLine(why, later, run.behind), ...readTexts(run)].join("\n");
}
