import type { FileTotals, StorageSummary } from "../../attachments/storage.types.ts";
import { TAP } from "@/components/claude.ui.tsx";
import { Panel } from "@/components/panel.tsx";
import { BiggestList, GroupsList } from "@/components/storage.lists.tsx";
import { Button } from "@/components/ui/button.tsx";
import { plural } from "@/lib/format.ts";
import { fmtBytes } from "@/lib/machine.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    images: (n: number) => plural(n, "image"), held: (what: string, size: string) => `${what} (${size}) held by deleted chats; freed when those chats are purged.`,
    live: (what: string) => `In chats: ${what}.`, deleted: (what: string, days: number) => `Deleted images: ${what}, kept ${days} days.`,
    loose: (what: string, days: number) => `No chat shows: ${what}, removed after ${days} days.`, previews: (size: string) => `Previews: ${size}.`, disk: (size: string) => `On disk: ${size}.`,
    emptyAsk: (size: string) => `Permanently delete the ${size} of images you deleted? This can't be undone. Deleted chats keep their images until those chats are purged.`,
    empty: "Empty deleted images", older: "Delete older than…", title: "Chat images", byProject: "By project", biggest: "Biggest images",
    one: "To delete one image, open its chat and use Files.",
  },
  {
    images: (n: number) => `${n} gambar`, held: (what: string, size: string) => `${what} (${size}) masih disimpan chat yang dihapus; dibebaskan saat chat itu dibuang permanen.`,
    live: (what: string) => `Di chat: ${what}.`, deleted: (what: string, days: number) => `Gambar yang dihapus: ${what}, disimpan ${days} hari.`,
    loose: (what: string, days: number) => `Tidak tampil di chat mana pun: ${what}, dihapus setelah ${days} hari.`, previews: (size: string) => `Preview: ${size}.`, disk: (size: string) => `Di disk: ${size}.`,
    emptyAsk: (size: string) => `Hapus permanen ${size} gambar yang sudah Anda hapus? Ini tidak bisa dibatalkan. Chat yang dihapus tetap menyimpan gambarnya sampai chat itu dibuang permanen.`,
    empty: "Kosongkan gambar terhapus", older: "Hapus yang lebih lama dari…", title: "Gambar chat", byProject: "Per proyek", biggest: "Gambar terbesar",
    one: "Untuk menghapus satu gambar, buka chat-nya lalu pakai Files.",
  },
);

const totals = (t: FileTotals): string => `${SAY().images(t.files)}, ${fmtBytes(t.bytes)}`;

/** "N images (X MB) held by deleted chats; freed when those chats are purged." */
export const heldText = (t: FileTotals): string => SAY().held(SAY().images(t.files), fmtBytes(t.bytes));

// "Deleted images", never "Trash": the Machine page's Trash panel is the cleanup trash, and the two must not read as one.
/** The images you deleted (what the server keeps for restore, minus what deleted chats hold): what Empty deleted images removes. */
export const deletedTotals = (s: StorageSummary): FileTotals =>
  ({ files: Math.max(0, s.trash.files - s.heldByTrashedChats.files), bytes: Math.max(0, s.trash.bytes - s.heldByTrashedChats.bytes) });

/** The totals as plain lines: what chats show, the deleted images, what no chat shows any more, previews and the disk. */
export function summaryLines(s: StorageSummary): string[] {
  const loose: FileTotals = { files: s.orphans.files + s.unreferenced.files, bytes: s.orphans.bytes + s.unreferenced.bytes };
  const t = SAY();
  return [
    t.live(totals(s.live)),
    t.deleted(totals(deletedTotals(s)), s.trashKeepDays),
    ...(s.heldByTrashedChats.files > 0 ? [heldText(s.heldByTrashedChats)] : []),
    ...(loose.files > 0 ? [t.loose(totals(loose), s.orphanKeepDays)] : []),
    t.previews(fmtBytes(s.thumbs.bytes)),
    t.disk(fmtBytes(s.disk.bytes)),
  ];
}

/** "Permanently delete the 12 MB of images you deleted? …" Deleted chats and their images stay. */
export const emptyTrashText = (bytes: number): string => SAY().emptyAsk(fmtBytes(bytes));
/** The button and confirm label of that action, for callers outside this panel. */
export const emptyDeletedLabel = (): string => SAY().empty;

interface Props { summary: StorageSummary; readOnly: boolean; busy: boolean; now: number; tick: number; onEmptyTrash: () => void; onCleanOlder: () => void }

/** Machine › Chat images: the totals, Empty deleted images and Delete older than… (owner only), by project, and the biggest images. */
export function StoragePanel({ summary, readOnly, busy, now, tick, onEmptyTrash, onCleanOlder }: Props) {
  const t = SAY();
  const action = readOnly ? undefined : (
    <span className="flex gap-2">
      {deletedTotals(summary).files > 0 && <Button size="xs" variant="outline" disabled={busy} onClick={onEmptyTrash} className={TAP}>{t.empty}</Button>}
      <Button size="xs" variant="outline" disabled={busy} onClick={onCleanOlder} className={TAP}>{t.older}</Button>
    </span>
  );
  return (
    <Panel title={t.title} action={action}>
      <ul className="flex flex-col gap-0.5 text-sm">{summaryLines(summary).map((l) => <li key={l}>{l}</li>)}</ul>
      <h3 className="text-xs font-medium text-muted-foreground">{t.byProject}</h3>
      <GroupsList now={now} tick={tick} />
      <h3 className="text-xs font-medium text-muted-foreground">{t.biggest}</h3>
      <BiggestList tick={tick} />
      <p className="text-xs text-muted-foreground">{t.one}</p>
    </Panel>
  );
}
