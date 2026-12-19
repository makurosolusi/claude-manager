import { TIER_ORDER } from "@/lib/model.tier.ts";

// Settings hub (PLAN/plan.settings.md): its sections and every entry in them. Type, range and default of a config.json key
// come from GET /api/config; this file only says where a setting lives on the page and how to find it.

/** Phone pairing UI (Paired devices, Pair a phone). On hold by owner order on 2026-12-11: phone development is not stable.
 *  The code and the /api/devices routes stay; flip this to bring the menu back. */
export const PHONE_UI_ENABLED = false;

/** The choices to offer for a config key: the `paired` terminal-input choice is left out while phone pairing is on hold, unless it is the saved value. */
export const visibleValues = (key: string, values: readonly string[], current: unknown): readonly string[] =>
  !PHONE_UI_ENABLED && key === "terminalInput" ? values.filter((v) => v !== "paired" || v === current) : values;

/** The words shown for a config choice whose stored value is a code ("en"); other choices show as stored. */
export const valueLabel = (key: string, value: string): string => (key === "nameStyle" ? ({ en: "English (default)", id: "Indonesian" }[value] ?? value) : value);

export const SECTIONS = [
  { id: "general", label: "General", description: "Appearance, privacy, stored data and updates." },
  { id: "claude-code", label: "Claude Code", description: "The Claude Code program, its settings and its library." },
  { id: "protection", label: "Protection", description: "What Claude does by itself and what it asks you first." },
  { id: "budget", label: "Budget", description: "Spend limits, routing and the models behind each tier." },
  { id: "managers", label: "Managers", description: "How managers run, recover and notify you." },
  { id: "feedback", label: "Feedback", description: "Where bug reports and ideas go, the reports still waiting and an optional inbox." },
  { id: "market", label: "Market", description: "The markets you trust for agents." },
  { id: "access", label: "Access", description: "Who may reach the dashboard." },
  { id: "service", label: "Service", description: "Keep the dashboard and managers running in the background." },
] as const;

export type SectionId = (typeof SECTIONS)[number]["id"];

export interface SettingEntry {
  /** Stable id, used in `?focus=` and as the element id `setting-<id>`. */
  id: string;
  section: SectionId;
  label: string;
  help: string;
  keywords?: readonly string[];
  /** Where the value lives. */
  store: "config" | "browser" | "dashboard" | "claude" | "policy" | "devices" | "markets" | "service" | "release" | "vault";
  /** Who sees a change: everyone using this computer, or this browser only. */
  scope: "machine" | "browser";
  /** What a change needs: nothing, a writable dashboard, or a writable dashboard opened on this computer. */
  gate: "none" | "write" | "local";
  /** A plain config.json key shown with the generic row. */
  configKey?: string;
  /** config.json keys an existing component changes. */
  covers?: readonly string[];
  /** Sub-heading inside the section. */
  group?: string;
}

const cfg = (section: SectionId, configKey: string, label: string, help: string, keywords?: readonly string[], group?: string): SettingEntry =>
  ({ id: configKey, section, label, help, keywords, store: "config", scope: "machine", gate: "local", configKey, group });

export const ENTRIES: readonly SettingEntry[] = [
  { id: "theme", section: "general", label: "Theme", help: "Light, dark, or follow the system.", keywords: ["dark", "light", "appearance", "mode"], store: "browser", scope: "browser", gate: "none" },
  { id: "privacy", section: "general", label: "Privacy mode", help: "Hide machine details now, for screenshots. Ends when the dashboard restarts.", keywords: ["screenshot", "hide"], store: "dashboard", scope: "machine", gate: "write" },
  cfg("general", "dashboardPrivacy", "Start in privacy mode", "Turn privacy mode on every time the dashboard starts.", ["screenshot", "hide"]),
  cfg("general", "storePromptText", "Keep prompt text", "Store the text of prompts in the local database; off keeps metadata only.", ["privacy", "database"]),
  { id: "about", section: "general", label: "About and updates", help: "Versions of claude-manager and Claude Code, and whether a newer release exists.", keywords: ["version", "update", "release"], store: "release", scope: "machine", gate: "none" },

  { id: "statusline", section: "claude-code", label: "Status line", help: "The claude-manager line under Claude Code's prompt: model, project, context, limits and workers. On by default.", keywords: ["statusline", "status bar", "footer", "context", "on", "off", "show", "hide"], store: "claude", scope: "machine", gate: "write" },
  { id: "claude", section: "claude-code", label: "Claude Code", help: "Connection, location, settings.json, plugins, MCP, hooks, skills, commands and CLAUDE.md.", keywords: ["path", "binary", "login", "plugins", "mcp", "hooks", "skills", "commands", "claude.md"], store: "claude", scope: "machine", gate: "write", covers: ["claudePath"] },

  cfg("protection", "logDetail", "Log detail", "What Logs records per action: full, basic (names only) or off (only who, what kind and the outcome).", ["audit", "logs", "record", "command"]),
  { id: "protection", section: "protection", label: "Protection", help: "Presets, mode, cells, sleep and authority.", keywords: ["policy", "preset", "sleep", "authority", "permissions"], store: "policy", scope: "machine", gate: "write" },

  { id: "budget", section: "budget", label: "Budget and routing", help: "Daily and weekly spend limits, subagent routing and the plan-mode guard.", keywords: ["spend", "limit", "usd", "cost", "routing", "plan guard"], store: "config", scope: "machine", gate: "write", covers: ["smart.routing", "smart.planGuard", "smart.budget.enabled", "smart.budget.dailyUsd", "smart.budget.weeklyUsd"] },
  { id: "models", section: "budget", label: "Models", help: "The model behind each tier.", keywords: ["tier", "opus", "sonnet", "haiku", "model"], store: "config", scope: "machine", gate: "write", covers: TIER_ORDER.filter((t) => t !== "other").map((t) => `tiers.${t}`) },

  { id: "autopilot", section: "managers", label: "Autopilot", help: "Managers recover by themselves and clean up after agents.", keywords: ["recover", "resume"], store: "config", scope: "machine", gate: "write", covers: ["autopilot"] },
  { id: "sounds", section: "managers", label: "Sounds", help: "Play a sound when Claude asks for confirmation, a turn ends, all tasks are done, a friend's message waits for review or a browser opens.", keywords: ["sound", "audio", "notification", "volume", "afplay"], store: "config", scope: "machine", gate: "write", covers: ["soundConfirm", "soundTurnEnd", "soundAllDone", "soundMessage", "soundBrowserOpen", "soundVolume"], group: "Sounds" },
  cfg("managers", "nameStyle", "Name style", "Language of new generated names, such as manager call names and terminal names: English (default) or Indonesian. Names already given stay.", ["name", "names", "english", "indonesian", "animal", "fruit"]),
  cfg("managers", "ownerLanguage", "Owner language", "The language every manager and worker writes to you in, such as id or Indonesian. None follows your messages.", ["language", "locale", "reply", "indonesian"]),
  cfg("managers", "drive", "Keep managers going", "A manager that stops with open tasks and nothing running is nudged to continue (at most every 20 minutes). Needs Autopilot.", ["drive", "idle", "tasks", "nudge", "wake"]),
  cfg("managers", "managerApprovals", "Manager answers workers", "A manager may answer its own workers' permission prompts, with a reason. Each answer is logged; you can still answer first.", ["approve", "approval", "permission", "worker", "sleep"]),
  cfg("managers", "managerApprovalGraceMin", "Manager answer window", "Minutes a worker's prompt waits for its manager while you sleep before it is denied (1 to 10).", ["grace", "timeout", "sleep"]),
  cfg("managers", "browserHistoryDays", "Browser history kept", "Days a closed browser session's log and page thumbnails are kept (1 to 365).", ["browser", "history", "retention", "thumbnail", "days"]),
  cfg("managers", "hostMaxManagers", "Managers at once", "How many managers may run at the same time.", ["limit", "concurrency"]),
  cfg("managers", "brainMirrorToAutoMemory", "Mirror brain to auto memory", "Copy a project's brain into Claude Code's auto memory.", ["brain", "memory"]),
  cfg("managers", "notifyCommand", "Notification command", "Program and arguments run for a notification; none uses the OS notifier.", ["notify", "alert"], "Notifications"),
  cfg("managers", "nodes.escalateAfterMin", "Escalate node reports", "Minutes before an unread node blocker, approval or alert sends you a notification; none turns it off.", ["node", "remote", "escalate"], "Nodes"),
  { id: "telegram", section: "managers", label: "Telegram", help: "Get notifications and talk to your manager from Telegram.", keywords: ["telegram", "bot", "chat", "notification", "afk", "quiet hours", "screenshot", "remote link", "reminder"], store: "config", scope: "machine", gate: "local", covers: ["telegram.enabled", "telegram.kinds", "telegram.quietHours", "telegram.summaryEveryMin", "telegram.managerId", "telegram.screenshots", "telegram.screenshotDirs", "telegram.screenshotDefaults", "telegram.reminders"], group: "Telegram" },

  // Feedback: keywords are plain words only; no entry ever holds a token value.
  cfg("feedback", "feedbackUrl", "Feedback server", "Where `claude-manager feedback` sends bug reports and ideas. Reports go there, so use a server you trust.", ["feedback", "bug", "idea", "report", "url", "address"]),
  { id: "feedback-test", section: "feedback", label: "Check the server", help: "Asks the server whether it is up, without sending anything.", keywords: ["feedback", "test", "health", "unreachable"], store: "dashboard", scope: "machine", gate: "local" },
  { id: "feedback-reader", section: "feedback", label: "Reader token (optional)", help: "Shows the inbox for the projects of this computer. Reports are sent without it. Saved in the secret vault and never shown again.", keywords: ["feedback", "token", "reader", "inbox", "secret"], store: "vault", scope: "machine", gate: "local" },
  { id: "feedback-inbox", section: "feedback", label: "Inbox", help: "Reports for the projects of this computer: take one, release it or resolve it.", keywords: ["feedback", "inbox", "take", "release", "resolve", "reports"], store: "dashboard", scope: "machine", gate: "local" },
  { id: "feedback-queue", section: "feedback", label: "Waiting reports", help: "Reports that are not delivered yet, why, and when they are tried again.", keywords: ["feedback", "queue", "waiting", "retry", "send now"], store: "dashboard", scope: "machine", gate: "local" },

  cfg("market", "marketAgentPublish", "Let the manager publish with my token", "The manager can publish and update your bots and divisions under your account, and every publish is logged. On by default.", ["publish", "manager", "market", "token"]),
  { id: "markets", section: "market", label: "Markets", help: "Trusted markets and the key pinned for each.", keywords: ["agents", "signature", "key"], store: "markets", scope: "machine", gate: "write" },

  { id: "devices", section: "access", label: "Paired devices", help: "Phones and computers that may use this dashboard.", keywords: PHONE_UI_ENABLED ? ["phone", "pair", "revoke"] : [], store: "devices", scope: "machine", gate: "write" },
  cfg("access", "dashboardHost", "Dashboard address", `Address the dashboard binds; 0.0.0.0 reaches every interface${PHONE_UI_ENABLED ? " and phones must pair" : ""}.`, ["host", "bind", "network"]),
  cfg("access", "dashboardPort", "Dashboard port", "Port of the dashboard.", ["port"]),
  cfg("access", "allowedHosts", "Allowed host names", "Extra Host names the dashboard answers to, such as a proxy's name.", ["proxy", "host"]),
  cfg("access", "allowedOrigins", "Allowed origins", "Extra origins that may write.", ["cors", "origin"]),
  cfg("access", "terminalInput", "Terminal input", PHONE_UI_ENABLED ? "Who may type into a terminal manager: this computer only, or paired devices too." : "Who may type into a terminal manager: this computer only, or other machines too.", ["terminal", "typing"]),

  { id: "service", section: "service", label: "Background service", help: "Start claude-manager at login and keep it running.", keywords: ["launchd", "login", "restart", "daemon"], store: "service", scope: "machine", gate: "write" },
];

export const isSettingsSection = (x: string | null | undefined): x is SectionId => SECTIONS.some((s) => s.id === x);

export const sectionOf = (id: SectionId) => SECTIONS.find((s) => s.id === id)!;

/** Every config.json key an entry gives a home to. */
export const keysOf = (e: SettingEntry): readonly string[] => [...(e.configKey ? [e.configKey] : []), ...(e.covers ?? [])];

/** Entries whose label, help, keywords or keys, or a server row's key and summary, hold every word of `q`. */
export function searchSettings(q: string, rows: readonly { key: string; summary: string }[] = []): SettingEntry[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const summary = new Map(rows.map((r) => [r.key, r.summary]));
  return ENTRIES.filter((e) => {
    if (e.store === "devices" && !PHONE_UI_ENABLED) return false;
    const keys = keysOf(e);
    const hay = [e.label, e.help, sectionOf(e.section).label, ...(e.keywords ?? []), ...keys, ...keys.map((k) => summary.get(k) ?? "")].join(" ").toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
