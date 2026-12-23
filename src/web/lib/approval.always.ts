import { words } from "../../lang/lang.ts";
import { fmtInt } from "./format.ts";

// The honest label of the "Always" button: what the CLI's permission suggestions would really remember, in words.

type Suggestion = Record<string, unknown>;

const SAY = words(
  {
    forChat: "for this chat", inProject: "in this project", inAll: "in all projects",
    more: (listed: string, n: number) => `${listed} and ${n} more`, allEdits: "all edits", accessTo: (dirs: string) => `access to ${dirs}`,
    allow: "Allow", alwaysAllow: "Always allow", andAllow: "allow", andAlwaysAllow: "always allow", and: " and ",
    buttonChat: "Allow for this chat",
  },
  {
    forChat: "untuk chat ini", inProject: "di proyek ini", inAll: "di semua proyek",
    more: (listed, n) => `${listed} dan ${fmtInt(n)} lainnya`, allEdits: "semua pengeditan", accessTo: (dirs) => `akses ke ${dirs}`,
    allow: "Izinkan", alwaysAllow: "Selalu izinkan", andAllow: "izinkan", andAlwaysAllow: "selalu izinkan", and: " dan ",
    buttonChat: "Izinkan untuk chat ini",
  },
);

const MAX_ITEMS = 3;
const asStrings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : []);

/** Where an update lasts: `session` is this chat only; the settings files are this project, or every project for the user file. */
function whereOf(destination: unknown): { scope: string; once: boolean } | null {
  if (destination === "session") return { scope: SAY().forChat, once: true };
  if (destination === "localSettings" || destination === "projectSettings") return { scope: SAY().inProject, once: false };
  if (destination === "userSettings") return { scope: SAY().inAll, once: false };
  return null;
}

const shorten = (items: string[]) => (items.length > MAX_ITEMS ? SAY().more(items.slice(0, MAX_ITEMS).join(", "), items.length - MAX_ITEMS) : items.join(", "));

/** One suggestion in words (`what` plus where), or null for a shape this page cannot describe. */
function phrase(s: Suggestion): { what: string; scope: string; once: boolean } | null {
  const where = whereOf(s.destination);
  if (!where) return null;
  if (s.type === "setMode" && s.mode === "acceptEdits") return { what: SAY().allEdits, ...where };
  if (s.type === "addDirectories") {
    const dirs = asStrings(s.directories);
    return dirs.length ? { what: SAY().accessTo(shorten(dirs)), ...where } : null;
  }
  if (s.type === "addRules" && s.behavior === "allow" && Array.isArray(s.rules) && s.rules.length) {
    const rules = (s.rules as { toolName?: unknown; ruleContent?: unknown }[]).map((r) => (typeof r?.toolName !== "string" ? "" : typeof r.ruleContent === "string" && r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName));
    return rules.every(Boolean) ? { what: shorten(rules), ...where } : null;
  }
  return null;
}

/** Each suggestion in words ("Bash(ls *) in this project", "all edits for this chat"), or null when any cannot be described. */
function described(suggestions: readonly Suggestion[]): { what: string; scope: string; once: boolean }[] | null {
  if (suggestions.length === 0) return null;
  const parts = suggestions.map(phrase);
  return parts.some((p) => p === null) ? null : (parts as { what: string; scope: string; once: boolean }[]);
}

/**
 * The full sentence of an "Always" answer, which sends every suggestion back: it names all of them, e.g. "Allow all edits
 * for this chat" or "Always allow Bash(ls *) in this project". Null when any suggestion cannot be described, so no button
 * is shown rather than one that promises less than it does.
 */
export function alwaysLabel(suggestions: readonly Suggestion[]): string | null {
  const items = described(suggestions);
  const t = SAY();
  return items && items.map((p, i) => `${i === 0 ? (p.once ? t.allow : t.alwaysAllow) : p.once ? t.andAllow : t.andAlwaysAllow} ${p.what} ${p.scope}`).join(t.and);
}

/** Where an "Always" answer is taken back: the Claude setting that holds it (`project`: this project's own), or null when it ends with the chat. */
export interface AlwaysUndo { list: "permissions.allow" | "permissions.additionalDirectories" | null; project: boolean }

/** The first list a lasting suggestion is written to; one that only lasts for the chat has none. */
export function alwaysUndo(suggestions: readonly Suggestion[]): AlwaysUndo {
  const lasting = suggestions.find((s) => whereOf(s.destination)?.once === false && (s.type === "addRules" || s.type === "addDirectories"));
  if (!lasting) return { list: null, project: false };
  return { list: lasting.type === "addRules" ? "permissions.allow" : "permissions.additionalDirectories", project: lasting.destination !== "userSettings" };
}

/** The short "Always" button and the items it remembers, listed under the buttons; null as for `alwaysLabel`. */
export function alwaysChoice(suggestions: readonly Suggestion[]): { button: string; items: string[] } | null {
  const items = described(suggestions);
  if (!items) return null;
  return { button: items.every((p) => p.once) ? SAY().buttonChat : SAY().alwaysAllow, items: items.map((p) => `${p.what} ${p.scope}`) };
}
