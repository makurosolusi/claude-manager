import { basename } from "node:path";
import type { AppGroup } from "./apps.group.ts";
import { isClaude } from "./orphans.ts";

/** What protection needs besides the group: the frontmost app and this process's own pids (self, host and dashboard parents). */
export interface ProtectCtx { frontAsn: string | null; selfPids: readonly number[] }

const SYSTEM_PATHS = ["/System/Library/", "/Library/Apple/", "/usr/", "/sbin/", "/bin/"];
// Remote access: closing one cuts the owner off from this computer. Matched on bundle id and name; name matching only ever protects.
// Also tailscale, zerotier, wireguard and VPN clients: closing one cuts the same way. Tested on the app and on every process in its group.
const REMOTE_ACCESS = new RegExp([
  "chrome[._-]?remote", "remoting[._-]?host", "remote[._-]?assistance", "remotedesktop", "remote desktop", "screensharing", "screen sharing", "teamviewer", "anydesk", "rustdesk",
  "parsec", "splashtop", "realvnc", "tigervnc", "tightvnc", "vnc viewer", "vnc server", "jump ?desktop", "nomachine", "\\bscreens\\b", "windows app", "logmein", "tailscale",
  "zerotier", "wireguard", "openvpn", "\\bvpn", "vpn\\b",
].join("|"), "i");
// The desktop itself and terminal apps: matched on the app's name or bundle id as a whole.
const DESKTOP_NAMES = /^(finder|dock|loginwindow|windowserver|systemuiserver|terminal|iterm2?|ghostty|warp|kitty|wezterm|alacritty)$/i;
const DESKTOP_IDS = /^com\.apple\.(finder|dock|loginwindow|windowserver|systemuiserver|terminal)$|iterm2|ghostty|dev\.warp|kovidgoyal\.kitty|wez\.wezterm|alacritty/i;
const REMOTE_PROGS = new Set(["ssh", "sshd", "mosh-server", "mosh-client"]);
const NO_TTY = new Set(["", "?", "??", "-"]);
const CM_COMMAND = /(?:^|[\s/\\])(?:claude-manager|src[\\/]cli\.ts)(?:\s|$)/;
const ANTHROPIC = /^com\.anthropic\./i;
/** Shown for an app that is not a regular windowed app. */
export const BACKGROUND_REASON = "menu-bar or background app";

/**
 * Why this app must never be suggested, or null. First match wins. Protection errs wide: a doubt is protection, and a
 * terminal that hosts any process with a tty (a shell, ssh, Claude Code) is protected whole.
 */
export function protectedReason(g: AppGroup, ctx: ProtectCtx): string | null {
  const { app } = g;
  if (app.type !== "Foreground") return BACKGROUND_REASON;
  if (SYSTEM_PATHS.some((p) => app.bundlePath.startsWith(p))) return "part of macOS";
  if (DESKTOP_NAMES.test(app.name) || DESKTOP_IDS.test(app.bundleId ?? "")) return "part of the desktop or a terminal";
  // Fail closed: an app whose own process we cannot see in the group is not one we can vouch for.
  if (!g.rows.some((r) => r.pid === app.pid)) return "its processes could not be read";
  if (REMOTE_ACCESS.test(`${app.bundleId ?? ""} ${app.name} ${app.bundlePath}`)) return "remote access to this Mac";
  if (g.rows.some((r) => REMOTE_ACCESS.test(r.command))) return "runs remote access or a VPN";
  if (g.rows.some((r) => REMOTE_PROGS.has(basename(r.command.split(/\s+/)[0] ?? "")))) return "remote access to this Mac";
  if (g.rows.some((r) => isClaude(r.command))) return "hosts Claude Code";
  if (g.rows.some((r) => ctx.selfPids.includes(r.pid) || CM_COMMAND.test(r.command))) return "runs claude-manager";
  if (ANTHROPIC.test(app.bundleId ?? "")) return "the Claude app";
  if (g.rows.some((r) => !NO_TTY.has(r.tty))) return "has a terminal session open";
  if (ctx.frontAsn !== null && app.asn === ctx.frontAsn) return "in front right now";
  return null;
}
