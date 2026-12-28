import { createHash } from "node:crypto";
import { TEXT_MAX, type Act, type Agent, type Point, type Probe, type Target, type Verdict } from "./desktop.types.ts";
import { isOtherRisk, isVague, riskOf, tidy } from "./desktop.words.ts";

// The rules that decide whether an agent's action goes, is asked or is refused (docs/plans/desktop-build-t2081.md §7).
// Pure. A rule that cannot decide never lets the action go.

/** Longest name shown in a question. */
const NAME_MAX = 160;
/** Enter in typed text, also the Unicode line and paragraph separators. */
const NEWLINE_RE = /[\r\n\p{Zl}\p{Zp}]/u;

// ---- input ----

const MODIFIERS: Record<string, string> = { cmd: "cmd", command: "cmd", shift: "shift", alt: "alt", option: "alt", opt: "alt", ctrl: "ctrl", control: "ctrl", fn: "fn" };
const KEY_ALIASES: Record<string, string> = { return: "enter", escape: "esc", page_up: "pageup", page_down: "pagedown", arrowup: "up", arrowdown: "down", arrowleft: "left", arrowright: "right" };
const NAMED_KEYS = new Set(["enter", "esc", "tab", "space", "backspace", "delete", "up", "down", "left", "right", "pageup", "pagedown", "home", "end",
  ...Array.from({ length: 12 }, (_, i) => `f${i + 1}`)]);

/** "cmd+shift+s" as modifiers and one key; null when a name is unknown or there is not exactly one key. */
export function parseKeys(keys: string): { mods: string[]; key: string } | null {
  const parts = keys.toLowerCase().split("+").map((p) => p.trim());
  const last = parts.pop() ?? "";
  const key = KEY_ALIASES[last] ?? last;
  if (!NAMED_KEYS.has(key) && !/^[\x21-\x7e]$/.test(key)) return null;
  const mods = parts.map((p) => (Object.hasOwn(MODIFIERS, p) ? MODIFIERS[p]! : ""));
  return mods.includes("") ? null : { mods: [...new Set(mods)].sort(), key };
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const count = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0;

function badPoint(at: unknown, what: string): string | null {
  if (!isRecord(at)) return `${what} is missing: give an element number or --px x,y.`;
  if ("ref" in at) return count(at.ref) ? null : `${what}: the element number must be 0 or more.`;
  const px = at.px;
  const ok = Array.isArray(px) && px.length === 2 && px.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0);
  return ok ? null : `${what}: a pixel is two numbers of 0 or more, as x,y.`;
}

/** What is wrong with an action, in words for the agent (typed text is never quoted); null when nothing is. */
export function badInput(act: unknown): string | null {
  if (!isRecord(act) || !["click", "drag", "scroll", "type", "key"].includes(act.verb as string)) return "Unknown action: use click, drag, scroll, type or key.";
  if (typeof act.snap !== "string" || !act.snap.trim()) return "--snap is missing: run `desktop see` and use its id.";
  if (act.verb === "type") {
    if (typeof act.text !== "string" || !act.text) return "The text to type is empty.";
    return Array.from(act.text).length > TEXT_MAX ? `The text is longer than ${TEXT_MAX} characters.` : null;
  }
  if (act.verb === "key") return typeof act.keys === "string" && parseKeys(act.keys) ? null : "Unknown key: use names such as enter, tab, esc or cmd+s.";
  const at = badPoint(act.at, "The target");
  if (at) return at;
  if (act.verb === "drag") return badPoint(act.to, "--to");
  if (act.verb === "scroll") {
    const { dx, dy } = act;
    return Number.isFinite(dx) && Number.isFinite(dy) && (dx !== 0 || dy !== 0) ? null : "--by needs two numbers dx,dy that are not both 0.";
  }
  if (act.button !== undefined && act.button !== "left" && act.button !== "right") return "The button is left or right.";
  return act.count === undefined || act.count === 1 || act.count === 2 ? null : "The click count is 1 or 2.";
}

export const pointText = (p: Point): string => ("ref" in p ? String(p.ref) : p.px.join(","));

// ---- targets ----

/** "AXTextArea" and "textarea" are the same kind. */
const kind = (s: string) => s.toLowerCase().replace(/^ax/, "");
const WINDOW_BUTTONS: Record<string, string> = { closebutton: "Close", minimizebutton: "Minimise", zoombutton: "Zoom", fullscreenbutton: "Zoom" };

/** The element's name; the window's own three buttons are named from their subrole. */
export const nameOf = (t: Target): string => tidy(t.name) || (WINDOW_BUTTONS[kind(t.subrole)] ?? "");

const isText = (v: unknown): v is string => typeof v === "string";
/** A probe the rules cannot read is an error, never a pass. */
function assertTarget(t: Target): void {
  if (![t.role, t.subrole, t.name, t.help].every(isText) || !t.context.every(isText) || typeof t.secure !== "boolean" || typeof t.trash !== "boolean") throw new Error("desktop probe: unreadable target");
}

/** What a yes covers: this agent, app, element and input. Anything else asks again. */
export function askKey(agent: Agent, act: Act, probe: Probe): string {
  const t = probe.target;
  const name = nameOf(t);
  const input = act.verb === "type" ? act.text : act.verb === "key" ? act.keys : "";
  const click = act.verb === "click" ? [act.button ?? "left", act.count ?? 1] : null;
  const to = probe.to ? [probe.to.role, nameOf(probe.to), probe.to.trash] : null;
  // An element without a name looks like any other one: its spot tells them apart, and stays the same in a new look.
  const parts = [agent.id, probe.bundleId, act.verb, t.role, t.subrole, name, t.help, t.context, probe.effect ?? null, input, click, to, name ? null : probe.spot];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

// ---- rules ----

/** macOS's own permission windows and our helper's card. */
const NEVER_IDS = new Set(["com.makuro.claude-manager.desktop", "com.apple.usernotificationcenter", "com.apple.accessibility.universalaccessauthwarn", "com.apple.securityagent", "com.apple.coreservices.uiagent"]);
const NEVER_APPS = new Set(["usernotificationcenter", "universalaccessauthwarn", "securityagent", "coreservicesuiagent"]);
/** Apps that can run commands or change the Mac: every action is asked. */
const PROTECTED_IDS = new Set([
  "com.apple.systempreferences", "com.apple.terminal", "com.googlecode.iterm2", "dev.warp.warp-stable", "net.kovidgoyal.kitty", "com.mitchellh.ghostty",
  "org.alacritty", "io.alacritty", "com.github.wez.wezterm", "com.microsoft.vscode", "com.todesktop.230313mzl4w4u92", "dev.zed.zed",
  "com.apple.scripteditor2", "com.apple.automator", "com.apple.shortcuts",
]);
const PROTECTED_APPS = new Set(["system settings", "system preferences", "terminal", "iterm2", "warp", "kitty", "ghostty", "alacritty", "wezterm", "code", "visual studio code", "cursor", "zed", "script editor", "automator", "shortcuts"]);

const isProtected = (p: Probe) => PROTECTED_IDS.has(p.bundleId.toLowerCase()) || PROTECTED_APPS.has(p.app.toLowerCase());

function isNever(p: Probe): boolean {
  if (NEVER_IDS.has(p.bundleId.toLowerCase()) || NEVER_APPS.has(p.app.toLowerCase())) return true;
  // The Desktop page, in any browser (also one we do not know). An editor or terminal with such a title is asked below.
  const title = tidy(p.title).toLowerCase();
  return !isProtected(p) && title.includes("desktop") && title.includes("claude-manager");
}

const isOurWindow = (p: Probe) => p.bundleId.toLowerCase().startsWith("com.makuro.claude-manager") || /claude-manager/i.test(`${p.app} ${p.title}`);

/** The first risky word on the elements, or in the dialog when the button's own name says nothing. */
function risky(probe: Probe): Extract<Verdict, { ask: unknown }> | null {
  const targets = probe.to ? [probe.target, probe.to] : [probe.target];
  const effect = tidy(probe.effect ?? "");
  const own = targets.flatMap((t) => [nameOf(t), t.help]);
  const vague = [...targets.map(nameOf), effect].some(isVague);
  const texts = [...own, effect, ...(vague ? targets.flatMap((t) => t.context) : [])];
  const found = riskOf(texts) ?? (texts.some(isOtherRisk) ? "send" : null);
  if (!found) return null;
  const onElement = own.some((t) => riskOf([t])) || !effect;
  return { ask: found, name: (onElement ? nameOf(probe.target) : effect) || effect || probe.app };
}

const PLAIN_KEYS = new Set(["up", "down", "left", "right", "tab", "esc", "backspace", "pageup", "pagedown"]);
const EDIT_KEYS = new Set(["c", "v", "x", "a", "z", "f"]);
const TEXT_APPS = new Set(["com.apple.textedit", "com.apple.notes", "com.apple.iwork.pages", "com.apple.pages"]);

/** Enter only types a new line or searches here. */
function enterIsHarmless(p: Probe): boolean {
  const { role, subrole } = p.target;
  if (kind(subrole) === "searchfield" || kind(role) === "searchfield") return true;
  return TEXT_APPS.has(p.bundleId.toLowerCase()) && kind(role) === "textarea";
}

/** Enter: a default button that passed the word check, or a place where Enter does nothing risky. */
function enter(probe: Probe, modified: boolean): Verdict {
  if (tidy(probe.effect ?? "") || (!modified && enterIsHarmless(probe))) return { go: true };
  return { ask: "enter", name: "Enter" };
}

const NAMELESS_ROLES = new Set(["textfield", "textarea", "combobox", "searchfield", "scrollarea", "scrollbar", "tabgroup", "tab", "row"]);
const NAMELESS_SUBROLES = new Set(["searchfield", "securetextfield", "tabbutton", "tablerow", "outlinerow"]);

function unnamed(act: Act, probe: Probe): Verdict {
  const t = probe.target;
  if (nameOf(t) || act.verb === "scroll" || NAMELESS_ROLES.has(kind(t.role)) || NAMELESS_SUBROLES.has(kind(t.subrole))) return { go: true };
  return { ask: "unnamed", name: "an unnamed control" };
}

const TAB_LEAVES = "A Tab leaves this field. End the text there, look again and type the rest.";
const ENTER_LEAVES = "Enter leaves this field. End the text there, look again and type the rest.";

/** A Tab or line break before the last character moves on, and the rest of the text would reach something nobody judged. */
function leavesField(text: string, p: Probe): string | null {
  const area = kind(p.target.role) === "textarea";
  if (area && TEXT_APPS.has(p.bundleId.toLowerCase())) return null;
  for (const c of text.replace(/(?:\r\n|.)$/su, "")) {
    if (c === "\t") return TAB_LEAVES;
    if (!area && NEWLINE_RE.test(c)) return ENTER_LEAVES;
  }
  return null;
}

function rules(act: Act, probe: Probe, yesKeys: Set<string>, agent: Agent): Verdict {
  if (badInput(act)) return { refuse: "bad-input" };
  assertTarget(probe.target);
  if (probe.to) assertTarget(probe.to);
  if (![probe.app, probe.bundleId, probe.title, probe.hash, probe.spot].every(isText)) throw new Error("desktop probe: unreadable window");
  if (act.verb === "drag" && !probe.to) throw new Error("desktop probe: no drop target");
  if (isNever(probe)) return { refuse: "never" };
  if (probe.target.secure || probe.to?.secure) return { refuse: "secure" };
  const leaves = act.verb === "type" ? leavesField(act.text, probe) : null;
  if (leaves) return { refuse: "bad-input", what: leaves };
  if (yesKeys.has(askKey(agent, act, probe))) return { go: true };
  if (isProtected(probe) || isOurWindow(probe)) return { ask: "protected-app", name: nameOf(probe.target) || probe.app };
  if (act.verb === "drag" && probe.to?.trash) return { ask: "delete", name: nameOf(probe.target) || "an item" };
  const word = risky(probe);
  if (word) return word;
  if (act.verb === "key") {
    const { mods, key } = parseKeys(act.keys)!;
    const held = mods.filter((m) => m !== "shift");
    if (key === "enter") return enter(probe, held.length > 0);
    if ((!held.length && PLAIN_KEYS.has(key)) || (mods.join() === "cmd" && EDIT_KEYS.has(key))) return { go: true };
    return tidy(probe.effect ?? "") ? { go: true } : { ask: "shortcut", name: act.keys };
  }
  if (act.verb === "type" && NEWLINE_RE.test(act.text)) {
    const verdict = enter(probe, false);
    if (!("go" in verdict)) return verdict;
  }
  return unnamed(act, probe);
}

/**
 * The verdict for `act` on what the helper found there. `agent` is who acts: it is part of the yes key, so a yes for one
 * agent never serves another. The caller has checked state, lock and snap, and removes a yes key once it was used.
 */
export function judge(act: Act, probe: Probe, yesKeys: Set<string>, agent: Agent): Verdict {
  try {
    const verdict = rules(act, probe, yesKeys, agent);
    return "ask" in verdict ? { ask: verdict.ask, name: Array.from(verdict.name).slice(0, NAME_MAX).join("") } : verdict;
  } catch {
    return { refuse: "helper" }; // the reason is in the verdict; the input is not logged, it may hold typed text
  }
}
