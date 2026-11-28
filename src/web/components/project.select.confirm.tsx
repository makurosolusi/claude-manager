import { displayOf } from "@/lib/projects.tree.ts";
import { firstOf } from "@/lib/projects.hidden.ts";

type Op = "add" | "remove";
/** A hide / unhide waiting for confirmation. */
export interface Pending {
  op: Op;
  entries: string[];
  /** Loaded projects the entries cover; a lower bound when an entry is a folder. */
  count: number;
  /** Display paths of selected folders (nodes with projects below). */
  folders: string[];
  /** Unhide: display paths of folder entries that go away. */
  vias: string[];
  /** Hide: covered projects the user did not select (raw paths), and the entries covering them. */
  extras: string[];
  extraVia: string[];
  /** Hide: a `$HOME` entry that needs "I understand". */
  broad: string | null;
}

const MAX_EXTRAS = 5;
const projectsText = (n: number) => `${n} project${n === 1 ? "" : "s"}`;
const listText = (xs: string[]) => (xs.length > 1 ? `${xs[0]} and ${xs.length - 1} more` : xs[0]);

/** Dialog title; a folder (or anything covering unselected projects) hides an unknown number more, so the count is "at least". */
export function pendingTitle(p: Pending): string {
  const open = p.folders.length > 0 || p.extras.length > 0 || p.broad !== null;
  return `${p.op === "add" ? "Hide" : "Unhide"} ${open && p.op === "add" ? "at least " : ""}${projectsText(p.count)}?`;
}

interface Props { p: Pending; home: string | null; ack: boolean; ackMissing: boolean; onAck: (v: boolean) => void }

/** Body of the hide / unhide dialog: what disappears, what else a folder entry reaches, and the `$HOME` confirmation. */
export function PendingBody({ p, home, ack, ackMissing, onAck }: Props) {
  const show = (xs: string[]) => xs.map((x) => displayOf(x, home));
  return (
    <span className="flex flex-col gap-2">
      <span>{p.op === "add" ? "They disappear from Projects. Their data stays, and you can unhide them under Hidden." : "They show in Projects again."}</span>
      {p.folders.length > 0 && <span>This hides the folder {listText(p.folders)}, so projects that appear under it later are hidden too.</span>}
      {p.extras.length > 0 && (
        <span role="alert" className="flex flex-col gap-1 text-foreground">
          <span>This also hides {projectsText(p.extras.length)} you did not select: {firstOf(show(p.extras), MAX_EXTRAS)}.</span>
          <span>This also hides projects added later under {listText(show(p.extraVia))}.</span>
        </span>
      )}
      {p.broad && (
        <label className="flex items-start gap-2 text-foreground">
          <input type="checkbox" checked={ack} onChange={(e) => onAck(e.target.checked)} className="mt-0.5 size-4 shrink-0" />
          <span>I understand this hides every project under {displayOf(p.broad, home)}{p.broad === home ? " (your home folder)" : ""}, including ones added later.{ackMissing && <span className="block text-tone-danger-fg">Tick the box to continue.</span>}</span>
        </label>
      )}
      {p.vias.length > 0 && <span>{listText(p.vias)} is hidden as a whole folder. Unhiding removes that folder entry, so every project under it shows again.</span>}
    </span>
  );
}
