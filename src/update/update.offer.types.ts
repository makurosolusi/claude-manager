// What the server tells the page about offering an update and going back (docs/plans/update-dialog-rollback-t2416.md).

/** One line of "What is new": the bold title of an entry in the release text and the plain text after it. */
export interface ReleaseNote { kind: "new" | "improved" | "fixed"; title: string; text: string }

/** Why the newest version is not offered on this computer: it did not work here, or the owner went back from it. */
export type HeldBackWhy = "failed" | "left";

/** The part of GET /api/update the dialog and Settings > About read. */
export interface UpdateOffer {
  /** Newer, may be installed here and not held back: the one rule for showing the dialog, the chip and the button. */
  offer: boolean;
  heldBack: { version: string; why: HeldBackWhy } | null;
  /** The version this computer can go back to, always lower than the running one; `ready` = its program is kept here, no download. */
  previous: { version: string; ready: boolean } | null;
  /** New first, at most 6; [] when the release text has no titles. */
  notes: ReleaseNote[];
}

/** POST /api/update/run: the newest version, the newest although it is held back, or back to `previous`. */
export type UpdateRunRequest = { again?: true } | { to: "previous" };

/** What a run does; missing on a run file written by an older version = "update". */
export type UpdateRunKind = "update" | "back";
