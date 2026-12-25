import type { ManagersSettings } from "../config/config.managers.ts";
import type * as realStore from "./brain.store.ts";
import type { BrainMeta, BrainOp, BrainView } from "./brain.types.ts";

export type CheckpointTrigger = "turn_end" | "context" | "exit" | "compact" | "stop" | "session_end" | "manual";

/** What the checkpointer needs of summarize-07's modules, injected so they can be faked. */
export interface DeltaResult {
  text: string;
  nextOffset: number;
  changed: boolean;
  lastAssistantText: string | null;
}
export interface CheckpointDeps {
  summarize: (args: { brain: BrainView; delta: string; model: string; claudeBin: string; timeoutMs?: number; signal?: AbortSignal }) => Promise<{ ops: BrainOp[]; costUsd: number; model: string }>;
  readDelta: (path: string, offset: number, opts: { maxBytes: number; showUserText?: boolean }) => DeltaResult;
  parseBrainUpdate: (text: string) => BrainOp[] | null;
  store?: Pick<typeof realStore, "readBrain" | "writeBrain" | "appendHistory" | "readMeta" | "writeMeta">;
  /** Epoch ms. */
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  settings?: Pick<ManagersSettings, "brainCheckpointMinIntervalMin">;
  showUserText?: boolean;
  claudeBin?: string;
  /** Defaults to the `basic` tier model of config.json. */
  model?: string;
  log?: (level: "info" | "warn" | "error", message: string) => void;
  /** The recorded failure of `key` appeared, changed session or went away. */
  onFailureChange?: (key: string) => void;
}

export interface EnqueueInput {
  key: string;
  session: string;
  transcriptPath: string;
  trigger: CheckpointTrigger;
  forced?: boolean;
  lastAssistantText?: string;
}
export interface EnqueueResult {
  queued: boolean;
  reason?: "throttled" | "coalesced" | "closing";
}
export interface CheckpointStatus {
  running: boolean;
  lastCheckpointAt?: string;
  failure?: BrainMeta["failure"];
  costWeek: BrainMeta["costWeek"];
}
export interface AppliedEvent {
  key: string;
  session: string;
  trigger: CheckpointTrigger;
  source: "checkpoint" | "brain-update";
  applied: BrainOp[];
  view: BrainView;
}
