import { useEffect, useState } from "react";
import { MODE_KEY, modeOf, USER_ONLY_MODES } from "../../policy/preset.builtin.ts";
import type { AgentsResponse } from "../../server/agents.types.ts";
import type { SettingsView } from "../../server/claude.types.ts";
import type { PresetsResponse } from "../../server/presets.types.ts";
import { useApi } from "./api.client.ts";
import { useClaude } from "./claude.api.ts";
import type { PermissionMode } from "./workspace.client.ts";

// The mode and the model a chat gets when the owner picks none, read from what Claude Code itself will read (the host's managerMode and
// roleDefaultModel). Unknown is null or undefined and is shown as "Default", never guessed.

type Settings = { effective: readonly Pick<SettingsView["effective"][number], "key" | "value" | "source" | "overridden">[] };
type Presets = Pick<PresetsResponse, "active" | "notes">;

const PLAIN_AGENT = "claude";
const BYPASS_OFF = ["permissions.disableBypassPermissionsMode", "disableBypassPermissionsMode"];
const OFF = "disable";

/** The mode a new session in this project starts in; null when it can't be told from here. */
export function defaultModeOf(settings: Settings | undefined, presets: Presets | undefined): PermissionMode | null {
  if (!settings) return null;
  const row = settings.effective.find((k) => k.key === MODE_KEY);
  const mode = modeOf(row?.value);
  // Claude Code ignores these two in a project's files, and what it starts in then depends on its version.
  if (mode && (row?.source === "project" || row?.source === "local") && USER_ONLY_MODES.includes(mode)) return null;
  if (mode === "bypassPermissions" && settings.effective.some((k) => BYPASS_OFF.includes(k.key) && k.value === OFF)) {
    // What a start then uses (preset.facts.ts `usable`): Auto, or Accept edits where the notes say Auto may not run.
    return presets ? (presets.notes.length === 0 ? "auto" : "acceptEdits") : null;
  }
  if (mode && mode !== "auto") return mode;
  // Auto, or nothing set: the server's notes say when Auto may not be there.
  return presets?.notes.length === 0 && (mode || presets.active === "auto") ? "auto" : null;
}

/** The model a chat of `agent` runs on without a pick; undefined when it can't be told from here. */
export function defaultModelOf(agent: string | null, agents: Pick<AgentsResponse, "items"> | undefined, settings: Settings | undefined): string | undefined {
  if (agent === PLAIN_AGENT) {
    const v = settings?.effective.find((k) => k.key === "model")?.value;
    return typeof v === "string" && v && v !== "default" ? v : undefined;
  }
  return agents?.items.find((a) => a.name === agent)?.model_id ?? undefined;
}

/**
 * The mode to show and whether it is just the default. `changed`: switched on this page; `running`: what the chat last said it runs in,
 * which counts only while it is `live`; `picked`: the owner's saved pick, what its next start gets.
 */
export function modeShown(m: { changed: string | null; running: string | null; picked: string | undefined; live: boolean; usual: string | null }): { shown: string | null; isDefault: boolean } {
  const shown = m.changed ?? (m.live ? m.running : null) ?? m.picked ?? m.usual;
  return { shown, isDefault: !m.changed && !m.picked && shown !== null && shown === m.usual };
}

export interface ChatDefaults { mode: PermissionMode | null; model: string | undefined }

/** The defaults of a chat of `agent` (its Claude Code agent name) in `cwd`; the settings are read again when the owner comes back to the page. */
export function useChatDefaults(cwd: string | undefined, agent: string | null): ChatDefaults {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const again = () => setTick((t) => t + 1);
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, []);
  const settings = useClaude<SettingsView>("/settings", cwd, tick);
  const presets = useApi<PresetsResponse>("/api/policy/presets", {}, tick);
  const agents = useApi<AgentsResponse>(agent && agent !== PLAIN_AGENT ? "/api/agents" : null);
  // A failed read, or one of the project before this one, is no default to show: it could be wrong.
  const read = settings.error || settings.stale ? undefined : settings.data;
  return { mode: cwd ? defaultModeOf(read, presets.error ? undefined : presets.data) : null, model: defaultModelOf(agent, agents.data, read) };
}
