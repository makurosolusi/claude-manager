// Background shell of a managed session, as the host reports it and the web drawer shows it. Node-free: the web imports it.

export type ShellState = "ok" | "late" | "very-late";
export type ShellExpectSource = "declared" | "class" | "history";

/** The Bash result of a background call: `Command running in background with ID: <id>. Output is being written to: <path>.` */
export const SHELL_LAUNCHED_RE = /^Command running in background with ID: (\S+?)\. Output is being written to: (\/\S+?\.output)/;

export interface ShellProgress {
  done: number;
  total: number;
  etaMs?: number;
  label?: string;
}

export interface ShellInfo {
  taskId: string;
  /** The Bash call's tool_use id (links the drawer to the tool row). */
  toolUseId?: string;
  /** Full command, masked, at most 4000 characters. */
  cmd: string;
  cwd: string;
  startedBy: "manager" | "worker";
  /** The role of the helper that started it, or the name its Agent call gave (`startedBy: "worker"`). */
  helper?: string;
  /** What that helper was asked to do (its Agent call's description). */
  helperJob?: string;
  managerId: string;
  task?: { ref: string; title: string };
  /** The Bash call's description. */
  why?: string;
  startedAt: number;
  expectedMs?: number;
  expectSource?: ShellExpectSource;
  progress?: ShellProgress;
  state: ShellState;
  /** Epoch ms the host found its process gone without an end event; set = finished (shown "ended", not as running). */
  endedAt?: number;
  outputFile?: string;
}
