import { CliError } from "../cli.error.ts";
import type { Config } from "../config/config.store.ts";
import type { Setting } from "../control/config.settings.ts";
import { parseChord } from "./shortcuts.chord.ts";

/** The dashboard's actions a key can be chosen for, by id: the same as its key table (src/web/lib/shortcuts.keys.ts), which a test checks. */
export const SHORTCUT_ACTIONS = [
  "dictate", "conversation", "endConversation", "replies", "search", "newChat", "findProject", "nextNeeds", "files", "notes", "reminders", "jobs", "messages",
  "working", "settings", "screenshot", "openFolder", "chats", "rail", "collapse", "menu", "minimize", "speech", "approval", "box", "question", "attach",
] as const;

/** Why "action=keys" cannot be used; null when it can. */
function faultOf(entry: string): string | null {
  const at = entry.indexOf("=");
  if (at < 0) return `"${entry}" is not "action=keys", such as notes=Alt+Shift+KeyX`;
  const id = entry.slice(0, at).trim(), keys = entry.slice(at + 1).trim();
  if (!(SHORTCUT_ACTIONS as readonly string[]).includes(id)) return `"${id}" is no shortcut; use one of ${SHORTCUT_ACTIONS.join(", ")}`;
  const chord = parseChord(keys);
  if (!chord) return `"${keys}" is no key; write Mod, Alt or Shift and the key's code name, such as Alt+Shift+KeyX`;
  return chord.mod || chord.alt ? null : `"${entry}" needs Mod or Alt, or typing would press it`;
}

/** The saved entries that can be read; a broken hand-edit is left out, never an error. */
export const shortcutEntries = (c: Config): string[] =>
  Array.isArray(c.shortcuts) ? c.shortcuts.filter((e) => typeof e === "string" && faultOf(e) === null) : [];

export const SHORTCUT_SETTINGS: readonly Setting[] = [
  {
    key: "shortcuts", type: "list", default: [], summary: "Your own keys for the dashboard's shortcuts, such as notes=Alt+Shift+KeyX (Settings › Shortcuts)", applies: "now",
    get: shortcutEntries,
    check: async (entry) => {
      const fault = faultOf(entry);
      if (fault) throw new CliError(`shortcuts: ${fault}`, 2);
    },
  },
];
