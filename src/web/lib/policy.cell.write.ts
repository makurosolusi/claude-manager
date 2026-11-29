import { useEffect, useState } from "react";
import type { Capability, Decision } from "../../policy/policy.types.ts";
import { CAP_PLAIN, DECISION_LABEL, needsConfirm } from "./policy.matrix.ts";
import { setCell } from "./policy.write.ts";

/** One cell write: `from` is the value before, so Undo can put it back. */
export interface CellChange { row: string; cap: Capability; from: Decision; to: Decision }
/** The last write, for the "Saved · Undo" notice; `undone` marks the write Undo made. */
export type SavedChange = CellChange & { undone: boolean };

/** The change Undo applies: the same cell, back to its previous value. */
export const undoOf = (c: CellChange): CellChange => ({ row: c.row, cap: c.cap, from: c.to, to: c.from });
/** `row.cap` key of a change. */
export const cellKey = (row: string, cap: Capability) => `${row}.${cap}`;

/** "Saved · coder · Push and publish: Block" / "Undone · coder · Push and publish is back to Ask". */
export function savedText(s: SavedChange): string {
  const what = `${s.row} · ${CAP_PLAIN[s.cap]}`;
  return s.undone ? `Undone · ${what} is back to ${DECISION_LABEL[s.to]}` : `Saved · ${what}: ${DECISION_LABEL[s.to]}`;
}

export interface CellWrite {
  busy: boolean;
  saved: SavedChange | null;
  /** An Allow on Push, Secrets or Settings waiting for its confirm. */
  confirm: CellChange | null;
  /** Values being written or just written, by `row.cap`, shown until the page refetches. */
  shown: Record<string, Decision>;
  /** Applies at once, except an Allow on Push, Secrets or Settings, which waits for `confirmed`. */
  change: (c: CellChange) => void;
  confirmed: () => void;
  cancel: () => void;
  undo: () => void;
  close: () => void;
}

/**
 * Immediate cell writes with Undo. `etag` is the page's; each write threads the returned etag into the next, so Undo
 * right after a save does not wait for the refetch. A failure rolls the cell back and goes to `onFailure`.
 */
export function useCellWrite(etag: string, onChanged: () => void, onFailure: (e: unknown) => void): CellWrite {
  const [tag, setTag] = useState(etag);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<SavedChange | null>(null);
  const [confirm, setConfirm] = useState<CellChange | null>(null);
  const [shown, setShown] = useState<Record<string, Decision>>({});
  useEffect(() => { setTag(etag); setShown({}); }, [etag]);

  const write = async (c: CellChange, undone: boolean) => {
    const k = cellKey(c.row, c.cap);
    setBusy(true);
    setShown((s) => ({ ...s, [k]: c.to }));
    try {
      const res = await setCell(c.row, { [c.cap]: c.to }, tag);
      setTag(res.etag);
      setSaved({ ...c, undone });
      onChanged();
    } catch (e) {
      setShown(({ [k]: _drop, ...rest }) => rest);
      onFailure(e);
    } finally {
      setBusy(false);
    }
  };
  return {
    busy, saved, confirm, shown,
    change: (c) => (needsConfirm(c.cap, c.to) ? setConfirm(c) : void write(c, false)),
    confirmed: () => { if (confirm) void write(confirm, false); setConfirm(null); },
    cancel: () => setConfirm(null),
    undo: () => { if (saved && !saved.undone) void write(undoOf(saved), true); },
    close: () => setSaved(null),
  };
}
