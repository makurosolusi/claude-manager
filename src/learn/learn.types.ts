// Shapes of the Learning card (T-510 task D): counts only, never a note, lesson or message text. Types only, so the web imports them.

/** Each window compared is this long: the last 14 days against the 14 before. */
export const LEARN_WINDOW_DAYS = 14;

export interface LearningStats {
  /** When it was taken (ISO). */
  at: string;
  /** Lasting rules and corrections taken from the owner's own messages (`_learn.json`). */
  owner: {
    /** Captured in this window. */
    captured: number;
    /** Captures in this window (and the one before) the owner had to say more than once. */
    repeats: number;
    repeatsPrev: number;
    /** Captured general rules now active for every project, and ones still waiting to become active. */
    activeGlobal: number;
    waiting: number;
  };
  /** Worker lessons (`lessons/*.json`); `hitsAfter` and `recurRate` are null until lessons report them. */
  lessons: {
    active: number;
    /** Times lessons were given to a worker at its start. */
    injected: number;
    /** Times a lesson's mistake came back after it was given; null when not reported yet. */
    hitsAfter: number | null;
    /** Share (0..1) of given lessons whose mistake came back; null when not reported yet. */
    recurRate: number | null;
  };
  /** Share (0..1) of workers' checked reports whose claims held, this window and the one before; null with no checked report. */
  workers: { acc: number | null; accPrev: number | null; n: number };
  /** The manager's memory. */
  brain: {
    /** Notes in use: every project's notes plus the notes for all projects. */
    live: number;
    /** Startup text of the most recently updated project, and its limit; null when there is no project memory yet. */
    injectedChars: number | null;
    budgetChars: number | null;
    /** Notes moved to the archive (still searchable, not loaded at startup). */
    archived: number;
    /** Notes tidied (merged, updated or closed) by the memory clean-up in this window. */
    merged14d: number;
  };
}
