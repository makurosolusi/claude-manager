// Every reason the Machine scan gives about a process or an app, as the CLI prints it. The page translates them
// (src/web/lib/machine.words.ts), so this stays pure: no node, no config.

export const PROC_REASONS = {
  detached: "Not started by claude-manager. If it's a scheduled job of yours, don't stop it.",
  dashboardLeftover: "a dashboard whose parent is gone",
  dashboard: "a dashboard started from a live terminal; stop it there",
  dashboardRecorded: "a running dashboard on record; stop it where it was started",
  chromeInUse: "headless Chrome whose parent still runs or can't be seen; stop that instead",
  qaBrowser: "a QA browser with a temporary profile that a test or an agent left running",
  chromeLeft: "headless Chrome left by a test or an agent",
  bunOrphan: "a bun process of this checkout whose parent is gone",
  manager: "a live manager; stop it from its page",
  managerLeftover: "its manager record is exited or the host is down",
  managerChild: "started by the host or a manager; stop the manager instead",
  hasTerminal: "has a terminal: one of your sessions",
  liveApp: "started by a live app (terminal, IDE, desktop): one of your sessions",
  unseenParent: "its parent can't be seen, so it is treated as yours",
  self: "this dashboard or the process that started it",
  host: "the running host (host.pid)",
  mcpOrphan: "an MCP server whose manager is gone",
  mcp: "the MCP server of a running claude",
  strayUnnamed: "host.pid is missing or stale, so this may be the running host",
  strayAttached: "a host started from a live process; stop it there",
  strayBusy: "a host with running children; it may be the live host",
  stray: "a host that host.pid doesn't name, with no parent or children left",
} as const;

export const zombieReason = (ppid: number) => `already exited; its parent pid ${ppid} must reap it` as const;

export type ProcReason = (typeof PROC_REASONS)[keyof typeof PROC_REASONS] | ReturnType<typeof zombieReason>;

/** The units an idle time is given in. */
export const IDLE_UNITS = { min: "min", hour: "h", day: "d" } as const;
export type IdleUnit = (typeof IDLE_UNITS)[keyof typeof IDLE_UNITS];

/** Why an app is suggested for closing; `size` as "2.0 GB", `idle` as "3 h". */
export const suggestReason = (name: string, size: string, idle: string): string => `${name} · ${size} · not used for ${idle}`;

/** Why an app is never suggested for closing. */
export const PROTECT_REASONS = {
  background: "menu-bar or background app",
  macos: "part of macOS",
  desktop: "part of the desktop or a terminal",
  unreadable: "its processes could not be read",
  remoteAccess: "remote access to this Mac",
  remoteOrVpn: "runs remote access or a VPN",
  claudeCode: "hosts Claude Code",
  claudeManager: "runs claude-manager",
  claudeApp: "the Claude app",
  terminalSession: "has a terminal session open",
  inFront: "in front right now",
} as const;

export type ProtectReason = (typeof PROTECT_REASONS)[keyof typeof PROTECT_REASONS];
