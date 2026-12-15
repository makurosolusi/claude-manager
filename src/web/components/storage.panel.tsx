import type { FileTotals, StorageSummary } from "../../attachments/storage.types.ts";
import { TAP } from "@/components/claude.ui.tsx";
import { Panel } from "@/components/panel.tsx";
import { BiggestList, GroupsList } from "@/components/storage.lists.tsx";
import { Button } from "@/components/ui/button.tsx";
import { plural } from "@/lib/format.ts";
import { fmtBytes } from "@/lib/machine.ts";

const totals = (t: FileTotals): string => `${plural(t.files, "image")}, ${fmtBytes(t.bytes)}`;

/** "N images (X MB) held by deleted chats; freed when those chats are purged." */
export const heldText = (t: FileTotals): string => `${plural(t.files, "image")} (${fmtBytes(t.bytes)}) held by deleted chats; freed when those chats are purged.`;

// "Deleted images", never "Trash": the Machine page's Trash panel is the cleanup trash, and the two must not read as one.
/** The images you deleted (what the server keeps for restore, minus what deleted chats hold): what Empty deleted images removes. */
export const deletedTotals = (s: StorageSummary): FileTotals =>
  ({ files: Math.max(0, s.trash.files - s.heldByTrashedChats.files), bytes: Math.max(0, s.trash.bytes - s.heldByTrashedChats.bytes) });

/** The totals as plain lines: what chats show, the deleted images, what no chat shows any more, previews and the disk. */
export function summaryLines(s: StorageSummary): string[] {
  const loose: FileTotals = { files: s.orphans.files + s.unreferenced.files, bytes: s.orphans.bytes + s.unreferenced.bytes };
  return [
    `In chats: ${totals(s.live)}.`,
    `Deleted images: ${totals(deletedTotals(s))}, kept ${s.trashKeepDays} days.`,
    ...(s.heldByTrashedChats.files > 0 ? [heldText(s.heldByTrashedChats)] : []),
    ...(loose.files > 0 ? [`No chat shows: ${totals(loose)}, removed after ${s.orphanKeepDays} days.`] : []),
    `Previews: ${fmtBytes(s.thumbs.bytes)}.`,
    `On disk: ${fmtBytes(s.disk.bytes)}.`,
  ];
}

/** "Permanently delete the 12 MB of images you deleted? …" Deleted chats and their images stay. */
export const emptyTrashText = (bytes: number): string =>
  `Permanently delete the ${fmtBytes(bytes)} of images you deleted? This can't be undone. Deleted chats keep their images until those chats are purged.`;
/** The button and confirm label of that action. */
export const EMPTY_DELETED = "Empty deleted images";

interface Props { summary: StorageSummary; readOnly: boolean; busy: boolean; now: number; tick: number; onEmptyTrash: () => void; onCleanOlder: () => void }

/** Machine › Chat images: the totals, Empty deleted images and Delete older than… (owner only), by project, and the biggest images. */
export function StoragePanel({ summary, readOnly, busy, now, tick, onEmptyTrash, onCleanOlder }: Props) {
  const action = readOnly ? undefined : (
    <span className="flex gap-2">
      {deletedTotals(summary).files > 0 && <Button size="xs" variant="outline" disabled={busy} onClick={onEmptyTrash} className={TAP}>{EMPTY_DELETED}</Button>}
      <Button size="xs" variant="outline" disabled={busy} onClick={onCleanOlder} className={TAP}>Delete older than…</Button>
    </span>
  );
  return (
    <Panel title="Chat images" action={action}>
      <ul className="flex flex-col gap-0.5 text-sm">{summaryLines(summary).map((l) => <li key={l}>{l}</li>)}</ul>
      <h3 className="text-xs font-medium text-muted-foreground">By project</h3>
      <GroupsList now={now} tick={tick} />
      <h3 className="text-xs font-medium text-muted-foreground">Biggest images</h3>
      <BiggestList tick={tick} />
      <p className="text-xs text-muted-foreground">To delete one image, open its chat and use Files.</p>
    </Panel>
  );
}
