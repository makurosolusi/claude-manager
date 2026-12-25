import { displayOf } from "@/lib/projects.tree.ts";
import { firstOf } from "@/lib/projects.hidden.ts";
import { words } from "../../lang/lang.ts";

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
const SAY = words(
  {
    title: (add: boolean, open: boolean, n: number) => `${add ? "Hide" : "Unhide"} ${open && add ? "at least " : ""}${projectsText(n)}?`,
    andMore: (first: string, n: number) => `${first} and ${n} more`,
    disappear: "They disappear from Projects. Their data stays, and you can unhide them under Hidden.", show: "They show in Projects again.",
    folder: (list: string) => `This hides the folder ${list}, so projects that appear under it later are hidden too.`,
    extras: (n: number, list: string) => `This also hides ${projectsText(n)} you did not select: ${list}.`,
    later: (list: string) => `This also hides projects added later under ${list}.`,
    understand: (at: string, home: boolean) => `I understand this hides every project under ${at}${home ? " (your home folder)" : ""}, including ones added later.`,
    tick: "Tick the box to continue.",
    vias: (list: string) => `${list} is hidden as a whole folder. Unhiding removes that folder entry, so every project under it shows again.`,
  },
  {
    title: (add, open, n) => `${add ? "Sembunyikan" : "Tampilkan lagi"} ${open && add ? "minimal " : ""}${n} proyek?`,
    andMore: (first, n) => `${first} dan ${n} lainnya`,
    disappear: "Proyek ini hilang dari Projects. Datanya tetap ada, dan bisa ditampilkan lagi dari Tersembunyi.", show: "Proyek ini muncul lagi di Projects.",
    folder: (list) => `Ini menyembunyikan folder ${list}, jadi proyek yang muncul di dalamnya nanti juga tersembunyi.`,
    extras: (n, list) => `Ini juga menyembunyikan ${n} proyek yang tidak Anda pilih: ${list}.`,
    later: (list) => `Proyek yang ditambahkan nanti di dalam ${list} juga tersembunyi.`,
    understand: (at, home) => `Saya paham ini menyembunyikan semua proyek di dalam ${at}${home ? " (folder home Anda)" : ""}, termasuk yang ditambahkan nanti.`,
    tick: "Centang kotak ini untuk lanjut.",
    vias: (list) => `${list} disembunyikan sebagai satu folder. Menampilkannya lagi menghapus folder itu dari list, jadi semua proyek di dalamnya muncul lagi.`,
  },
);
const listText = (xs: string[]) => (xs.length > 1 ? SAY().andMore(xs[0]!, xs.length - 1) : xs[0]!);

/** Dialog title; a folder (or anything covering unselected projects) hides an unknown number more, so the count is "at least". */
export function pendingTitle(p: Pending): string {
  const open = p.folders.length > 0 || p.extras.length > 0 || p.broad !== null;
  return SAY().title(p.op === "add", open, p.count);
}

interface Props { p: Pending; home: string | null; ack: boolean; ackMissing: boolean; onAck: (v: boolean) => void }

/** Body of the hide / unhide dialog: what disappears, what else a folder entry reaches, and the `$HOME` confirmation. */
export function PendingBody({ p, home, ack, ackMissing, onAck }: Props) {
  const show = (xs: string[]) => xs.map((x) => displayOf(x, home));
  return (
    <span className="flex flex-col gap-2">
      <span>{p.op === "add" ? SAY().disappear : SAY().show}</span>
      {p.folders.length > 0 && <span>{SAY().folder(listText(p.folders))}</span>}
      {p.extras.length > 0 && (
        <span role="alert" className="flex flex-col gap-1 text-foreground">
          <span>{SAY().extras(p.extras.length, firstOf(show(p.extras), MAX_EXTRAS))}</span>
          <span>{SAY().later(listText(show(p.extraVia)))}</span>
        </span>
      )}
      {p.broad && (
        <label className="flex items-start gap-2 text-foreground">
          <input type="checkbox" checked={ack} onChange={(e) => onAck(e.target.checked)} className="mt-0.5 size-4 shrink-0" />
          <span>{SAY().understand(displayOf(p.broad, home), p.broad === home)}{ackMissing && <span className="block text-tone-danger-fg">{SAY().tick}</span>}</span>
        </label>
      )}
      {p.vias.length > 0 && <span>{SAY().vias(listText(p.vias))}</span>}
    </span>
  );
}
