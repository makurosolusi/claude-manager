import {
  Activity, ArrowDown, Bug, Cable, CircleAlert, CircleStop, Trash2, ClipboardCheck, ClipboardList, BellRing, ScrollText, BookKey, ArrowRight, ArrowUp, Ban, BookOpen, Boxes, Bot, Brain, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronsLeft,
  ChevronsRight, ChevronsUpDown, CircleCheck, CircleDashed, CircleHelp, CirclePause, CircleSlash, Clock, Code, Coins, Columns3, Compass, Copy,
  Cpu, DatabaseZap, Ellipsis, Feather, FolderGit2, FolderOpen, FunnelX,
  Gauge, Gem, Gift, GitBranch, Glasses, Globe,Group, Hammer, HardDrive, Inbox, Layers, LayoutDashboard, Leaf, ListChecks, ListFilter, ListTodo, LoaderCircle, Lock,
  Mail, MessageCircleQuestionMark, MessageSquare,MessagesSquare, Monitor, Moon, MousePointerClick,NotebookPen, OctagonX, PenLine, Plug, Radio, Rocket, RotateCcw, Rows3, Rows4, Scissors,
  Crown, Pencil, Search, SearchX, ShieldCheck, Shrink, SlidersHorizontal, SquareTerminal, Sun, Telescope, TextSearch, Timer, TriangleAlert, Undo2, UserCog, UserRound, Users,
  Laptop, Menu, Store, Network, PanelLeftClose, PanelLeftOpen, Send, Server, ServerOff, Settings, Shield, Smile, Sparkles, WifiOff, Workflow, Wrench, X, Zap, type LucideIcon,
} from "lucide-react";
import type { RunOutcome, TaskPriority, TaskStatus } from "../../tasks/tasks.types.ts";
import type { AgentSource } from "./agents.facets.ts";
import type { ModelFamily, TierKey } from "./model.tier.ts";
import type { TaskAct } from "./tasks.verdict.ts";
import { toolKind } from "./tool.kinds.ts";

/** Icon per model family. */
export const FAMILY_ICON: Record<ModelFamily, LucideIcon> = { opus: Gem, sonnet: Feather, haiku: Leaf, fable: BookOpen, other: Cpu };
/** Icon per tier (think/work/basic/other). */
export const TIER_ICON: Record<TierKey, LucideIcon> = { think: Brain, work: Hammer, basic: Zap, other: CircleHelp };
/** Icon per preset role. */
export const ROLE_ICON: Record<string, LucideIcon> = {
  manager: Workflow, architect: Compass, coder: Code, reviewer: ShieldCheck, researcher: Telescope, writer: PenLine, steward: BookKey, releaser: Rocket, tester: ClipboardCheck, debugger: Bug, seo: TextSearch, toolsmith: Wrench, critic: Glasses,
  main: SquareTerminal, subagent: Bot,
};
/** Icon for any non-preset (custom or built-in) role. */
export const CUSTOM_ROLE_ICON: LucideIcon = UserRound;

/** Icon per session status. */
export const STATUS_ICON = { live: Radio, idle: CirclePause, ended: CircleCheck } satisfies Record<string, LucideIcon>;
/** Icon per task status (board columns). */
export const TASK_STATUS_ICON: Record<TaskStatus, LucideIcon> = { backlog: Inbox, todo: ListTodo, in_progress: Activity, review: ClipboardCheck, blocked: Ban, done: CircleCheck, cancelled: CircleSlash };
/** Icon of a decision on finished work, in a task's details; the other buttons are words only. */
export const TASK_ACT_ICON: Partial<Record<TaskAct, LucideIcon>> = { accept: Check, sendBack: Undo2 };
/** Icon per task priority; 2 (normal) is never badged. */
export const PRIORITY_ICON: Record<TaskPriority, LucideIcon> = { 0: ArrowUp, 1: ArrowUp, 2: ArrowRight, 3: ArrowDown };
/** Icon per outcome of a task's run. */
export const OUTCOME_ICON: Record<RunOutcome, LucideIcon> = { verified: CircleCheck, unverified: CircleHelp, partial: TriangleAlert, failed: CircleAlert, stalled: TriangleAlert, stopped: CircleStop };
/** Icon of a job's state, in the order `statusOf` (jobs.client.ts) words it. */
export const jobStatusIcon = (j: { status: string; waitingForOk?: unknown }): LucideIcon =>
  j.waitingForOk ? BellRing : j.status === "paused" ? CirclePause : j.status === "active" ? Clock : j.status === "done" ? CircleCheck : j.status === "expired" ? CircleStop : Trash2;
/** Icon of where an agent comes from (`sourceKey`, agents.facets.ts). */
export const SOURCE_ICON: Record<AgentSource, LucideIcon> = { preset: Workflow, yours: UserRound, market: Store, plugin: Plug, builtin: Sparkles, external: FolderOpen };
/** Icon per context level. */
export const LEVEL_ICON = { ok: Gauge, warn: TriangleAlert, danger: OctagonX } satisfies Record<string, LucideIcon>;
/** Icon per stop reason; unknown reasons fall back to CircleSlash. */
export const STOP_ICON: Record<string, LucideIcon> = {
  end_turn: CircleCheck, tool_use: Wrench, max_tokens: Scissors, refusal: Ban, stop_sequence: CircleSlash, pause_turn: CirclePause,
};

/** Navigation icons. */
export const NAV_ICON = { notes: NotebookPen, workspace: MessageSquare, central: MessageCircleQuestionMark, tasks: ListTodo, requests: ClipboardList, reminders: BellRing, jobs: Timer, logs: ScrollText, memory: Brain, overview: LayoutDashboard, projects: FolderGit2, sessions: MessagesSquare, agents: UserCog, divisions: Network, policy: Shield, roles: Users, live: Radio, managers: Bot, claude: Sparkles, machine: HardDrive, nodes: Server, contacts: Users, messages: Mail, telegram: Send, market: Store, faces: Smile, settings: Settings, browser: Globe, desktop: MousePointerClick,whatsnew: Gift, workOverview: ListChecks, tools: Wrench };
/** The icon of a section tab by its path: the one in the heading of the page it opens. "/inbox" is the action "Connect a device". */
export const SECTION_ICON: Readonly<Record<string, LucideIcon>> = {
  "/managers": NAV_ICON.managers, "/live": NAV_ICON.live, "/managers/work": NAV_ICON.workOverview, "/agents": NAV_ICON.agents, "/divisions": NAV_ICON.divisions, "/tools": NAV_ICON.tools, "/market": NAV_ICON.market,
  "/reminders": NAV_ICON.reminders, "/jobs": NAV_ICON.jobs, "/notes": NAV_ICON.notes, "/memory": NAV_ICON.memory, "/analytics": NAV_ICON.overview, "/projects": NAV_ICON.projects, "/sessions": NAV_ICON.sessions,
  "/machine": NAV_ICON.machine, "/remotes": NAV_ICON.nodes, "/inbox": Cable,
};
/** "Needs you" as a heading, tab or tile: the icon of its Overview card. */
export const NEEDS_ICON: LucideIcon = CircleHelp;
/** "Not checked" on a page that also shows `NEEDS_ICON`. */
export const UNCHECKED_ICON: LucideIcon = CircleDashed;
/** Icons for the app shell (sidebar, drawer, top bar). */
export const SHELL_ICON = { menu: Menu, close: X, collapse: PanelLeftClose, expand: PanelLeftOpen, host: Server, hostDown: ServerOff };
/** Icon per Claude Code config source (settings scopes, plugins, ancestor CLAUDE.md, claude-manager's own entries). */
export const SCOPE_ICON: Record<string, LucideIcon> = {
  managed: Lock, user: UserRound, project: FolderGit2, local: Laptop, plugin: Plug, ancestor: FolderOpen, "claude-manager": Workflow,
};
/** KPI card icons. */
export const KPI_ICON = { cost: Coins, requests: Activity, sessions: MessagesSquare, cache: DatabaseZap, tokens: Layers, agents: Bot };
/** Table-toolkit and generic UI icons. */
export const UI_ICON = {
  project: FolderOpen, branch: GitBranch, prompt: MessageSquare, compaction: Shrink, time: Clock, duration: Timer,
  search: Search, filter: ListFilter, group: Group, view: Columns3, densityCompact: Rows4, densityComfortable: Rows3, reset: FunnelX,
  first: ChevronsLeft, prev: ChevronLeft, next: ChevronRight, last: ChevronsRight, gap: Ellipsis,
  sortAsc: ArrowUp, sortDesc: ArrowDown, sortIdle: ChevronsUpDown, collapsed: ChevronRight, expanded: ChevronDown, check: Check, remove: X,
  empty: Inbox, noMatch: SearchX, error: TriangleAlert, retry: RotateCcw, offline: WifiOff, loading: LoaderCircle,
  themeSystem: Monitor, themeLight: Sun, themeDark: Moon,
  crown: Crown, edit: Pencil, lock: Lock, copy: Copy, viewAll: ArrowRight, unpriced: CircleHelp, model: Boxes, tier: SlidersHorizontal, back: ChevronLeft,
} satisfies Record<string, LucideIcon>;

/** Icon for a tool name, from the one table of tools (tool.kinds.ts). */
export const toolIcon = (name: string): LucideIcon => toolKind(name).icon;
