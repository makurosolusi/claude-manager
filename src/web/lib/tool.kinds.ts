import {
  BellRing, BookOpen, Bot, Brain, CircleHelp, CircleStop, ClipboardList, Coins, Download, FilePen, FilePlus, FileText, FolderSearch, Globe, History, ImageIcon,
  LayoutDashboard, Link as LinkIcon, ListChecks, ListPlus, ListTodo, MessagesSquare, Moon, Network, NotebookPen, Plug, Search, Send, ShieldCheck, SlidersHorizontal,
  Sparkles, SquareTerminal, TextSearch, Timer, Volume2, Wrench, type LucideIcon,
} from "lucide-react";
import type { Act } from "./act.ts";

// The one table of tools: still icon, activity and, for a row without words of its own, which words (chat.tool.line.ts).
// docs/plans/activity-marks.md

export type Said =
  | "taskAdded" | "taskUpdated" | "tasksSeen" | "helperStopped" | "messageSent" | "skillUsed" | "toolSought" | "recalled" | "telegramSent" | "peerTalked"
  | "reportSent" | "browserUsed" | "terminalUsed" | "permission" | "requests" | "question" | "reminders" | "schedule" | "spoke" | "pictureShown"
  | "helpersSeen" | "appSeen" | "settingChanged" | "linkSought" | "approvalAsked" | "dashboardUsed" | "divisionSwitched"
  | "workHanded" | "projectsSeen";

export interface ToolKind { icon: LucideIcon; act: Act; say?: Said }

/** `cm:` is claude-manager's own server; `*` stands for any text. An exact name wins, then the first pattern. */
const TABLE: readonly [names: string, icon: LucideIcon, act: Act, say?: Said][] = [
  ["Read NotebookRead", FileText, "read"], ["Edit MultiEdit", FilePen, "write"], ["Write", FilePlus, "write"], ["NotebookEdit", NotebookPen, "write"],
  ["Bash", SquareTerminal, "run"], ["Grep", TextSearch, "look"], ["Glob LS", FolderSearch, "look"], ["WebSearch", Globe, "web"], ["WebFetch", Download, "web"],
  ["Agent Task", Bot, "helpers"], ["AskUserQuestion", CircleHelp, "you"], ["ExitPlanMode", ListTodo, "you"], ["TodoWrite", ListTodo, "plan"],
  ["TaskCreate", ListPlus, "plan", "taskAdded"], ["TaskUpdate", ListChecks, "plan", "taskUpdated"], ["TaskGet TaskList TodoRead", ListTodo, "plan", "tasksSeen"],
  ["TaskStop", CircleStop, "tool", "helperStopped"], ["SendMessage", Send, "send", "messageSent"], ["Skill", Sparkles, "tool", "skillUsed"],
  ["ToolSearch", Search, "look", "toolSought"], ["BashOutput", SquareTerminal, "run"], ["KillShell", CircleStop, "run"],
  ["cm:brain_*", Brain, "brain"], ["cm:chat_recall", History, "brain", "recalled"], ["cm:telegram_*", Send, "send", "telegramSent"],
  ["cm:peer_*", MessagesSquare, "send", "peerTalked"], ["cm:central_report cm:node_report cm:feedback_send", Send, "send", "reportSent"],
  ["cm:browser_*", Globe, "web", "browserUsed"], ["cm:terminal_*", SquareTerminal, "run", "terminalUsed"],
  ["cm:request_policy_change cm:*grant* cm:record_decision", ShieldCheck, "tool", "permission"], ["cm:request* cm:tasks_close", ClipboardList, "plan", "requests"],
  ["cm:owner_question", CircleHelp, "send", "question"], ["cm:remind_*", BellRing, "plan", "reminders"], ["cm:job_*", Timer, "plan", "schedule"],
  ["cm:speak cm:voice_*", Volume2, "speak", "spoke"], ["cm:proof_share cm:show_owner", ImageIcon, "send", "pictureShown"], ["cm:list_workers cm:status", Bot, "look", "helpersSeen"],
  ["cm:app_read", LayoutDashboard, "look", "appSeen"], ["cm:usage", Coins, "look", "appSeen"], ["cm:guide", BookOpen, "look", "appSeen"],
  ["cm:app_change", SlidersHorizontal, "tool", "settingChanged"], ["cm:sleep", Moon, "tool", "settingChanged"], ["cm:open_link", LinkIcon, "look", "linkSought"],
  ["cm:approve", ShieldCheck, "tool", "approvalAsked"], ["cm:drive_dashboard", LayoutDashboard, "tool", "dashboardUsed"],
  ["cm:manager_switch_division", Network, "tool", "divisionSwitched"], ["cm:central_delegate", Send, "send", "workHanded"],
  ["cm:central_overview", LayoutDashboard, "look", "projectsSeen"],
];

const EXACT = new Map<string, ToolKind>();
const PATTERNS: [RegExp, ToolKind][] = [];
for (const [names, icon, act, say] of TABLE) {
  for (const name of names.replaceAll("cm:", "mcp__cm__").split(" ")) {
    if (name.includes("*")) PATTERNS.push([new RegExp(`^${name.replaceAll("*", ".*")}$`), { icon, act, say }]);
    else EXACT.set(name, { icon, act, say });
  }
}

/** The table's entry for a tool; undefined for one claude-manager does not know. */
export const knownTool = (name: string): ToolKind | undefined => EXACT.get(name) ?? PATTERNS.find(([re]) => re.test(name))?.[1];

/** Every tool's icon and activity: an unknown one is a plug (another server's; a browser server is the web) or a wrench. */
export function toolKind(name: string): ToolKind {
  const known = knownTool(name);
  if (known) return known;
  if (!name.startsWith("mcp__")) return { icon: Wrench, act: "tool" };
  return { icon: Plug, act: /browser|chrome|playwright/i.test(name) ? "web" : "tool" };
}
