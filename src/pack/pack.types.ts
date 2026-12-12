// The context pack (roles plan R1): which commands verify a change here and how long they take, plus commands that
// flaked. Built host-side from worker traces; hooks only read the finished file (pack.inject.ts).

export type CmdKind = "test" | "typecheck" | "build" | "lint";

/** `<appDir>/packs/<projectKey>.json`. */
export interface PackFile {
  v: 1;
  etag: string;
  commands: { kind: CmdKind; cmd: string; p50Ms?: number; n?: number }[];
  flakes: { cmd: string; sig: string; n: number; lastAt: string }[];
}

/** One line of `<appDir>/packs/<projectKey>.cmds.jsonl`: the verify commands one worker ran. */
export interface CmdTimeLine {
  at: string;
  role: string;
  /** The project folder, so the host can read its package.json when it builds the pack. */
  cwd?: string;
  runs: { cmd: string; ms: number; exit: number | null }[];
  flakes?: { cmd: string; sig: string }[];
}

/** The pack text a worker gets is at most this long (pack + lessons stay under ~900). */
export const PACK_CAP_CHARS = 500;
/** Longest command text kept in a pack or a line. */
export const CMD_MAX_CHARS = 80;
/** Longest flake signature kept. */
export const SIG_MAX_CHARS = 60;
