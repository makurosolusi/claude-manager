// What every AI did, as the Activity page shows it (docs/plans/work-log.md). No node imports: the web bundle reads this.

/** Tool calls of one group, by what they touch. */
export interface WorkCounts { commands: number; files: number; web: number; helpers: number; other: number }

export type ModelState = "running" | "ok" | "failed" | "unknown";

export type WorkItem =
  | {
    kind: "work"; id: string; at: string; firstAt: string;
    /** The server's local day of the group, to ask for its steps. */
    day: string;
    sessionId: string; agentId?: string; who: string; managerId?: string; title: string; task?: string; project: string;
    counts: WorkCounts; failed?: number; costUsd: number | null;
  }
  | { kind: "model"; id: string; at: string; purpose: string; model: string; ms?: number; costUsd: number | null; state: ModelState; why?: string }
  | { kind: "problem"; id: string; at: string; where: "dashboard" | "host"; text: string; times: number };

export interface WorkStep { id: string; at: string; tool: string; target?: string; command?: string; failed?: boolean }

export interface WorkResponse { items: WorkItem[]; next?: string }
export interface WorkStepsResponse { steps: WorkStep[]; next?: string }
