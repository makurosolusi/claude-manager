import type { ToolGroup, ToolWords } from "../tools/tools.types.ts";

/** How far a toolbox tool may go. A secret named "*" means "any secret" (the scan could not tell which). */
export interface ToolboxReach { project: "none" | "read" | "change"; network: boolean; hosts: string[]; secrets: string[] }

export interface ToolArg { name: string; does: string; required?: boolean }

/** What the author says about a tool; `version` and `uid` are given by the store. */
export interface ManifestInput {
  id: string;
  purpose: ToolWords;
  group: ToolGroup;
  usedBy: string[];
  args: ToolArg[];
  timeoutS: number;
  reach: ToolboxReach;
}

/** tool.json. `uid` keeps two computers' tools of the same name apart. */
export interface ToolManifest extends ManifestInput { v: 1; uid: string; version: number }

/** One declarative test of cases.json; `stdout` lists texts the output must contain. */
export interface ToolCase { args: string[]; stdin?: string; exit: number; stdout: string[] }

/** `approved` is the owner's answer, a no with `ok: false`; `unanswered` takes his answers to that content back. */
export const EVENT_NAMES = ["created", "tested", "reviewed", "approved", "unanswered", "shared", "rolled-back", "archived", "restored", "candidate"] as const;
export type EventName = (typeof EVENT_NAMES)[number];

/**
 * Who did it. `agentId` (a worker) or `session` (a main thread) is what proves a reviewer is not the author. The owner
 * has neither, only a display `name`.
 */
export interface Actor { agentType: string; managerId: string; device: string; agentId?: string; session?: string; name?: string }

export interface HistoryEvent {
  at: string;
  id: string;
  version: number;
  event: EventName;
  by: Actor;
  project: string;
  why: string;
  sha256: string;
  reach: ToolboxReach;
  ok?: boolean;
  /** On an approval: the owner said yes to running this content without limits. */
  unconfined?: true;
}

export interface BrokenLine { line: number; why: string }
export interface History { events: HistoryEvent[]; broken: BrokenLine[] }

export interface LoadedVersion {
  manifest: ToolManifest;
  entry: string;
  /** Every file of the version by relative path, tool.json and cases.json included. */
  files: Record<string, string>;
  cases: ToolCase[];
  sha256: string;
  dir: string;
  /** Damaged history lines, for the caller to show. */
  broken: BrokenLine[];
}
