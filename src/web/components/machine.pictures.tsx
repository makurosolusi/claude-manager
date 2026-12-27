import { useState } from "react";
import { Image, ImageOff } from "lucide-react";
import { attachmentUrl } from "../../attachments/attachments.types.ts";
import type { StorageItem, StorageSummary } from "../../attachments/storage.types.ts";
import { CardActions, type CardMenuItem } from "@/components/card.actions.tsx";
import { TAP } from "@/components/claude.ui.tsx";
import { Panel } from "@/components/panel.tsx";
import { GroupsList, usePaged } from "@/components/storage.lists.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Fold } from "@/components/ui/fold.tsx";
import { SkeletonBar } from "@/components/ui/skeleton.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { useApi } from "@/lib/api.client.ts";
import { locateParam } from "@/lib/chat.locate.ts";
import { REOPEN_PARAM } from "@/lib/chat.reopen.ts";
import { DISK_SAY } from "@/lib/machine.disk.words.ts";
import { fmtBytes } from "@/lib/machine.ts";
import { privacyHidden } from "@/lib/privacy.ts";
import { storageItems } from "@/lib/storage.client.ts";
import { deletedTotals } from "@/lib/storage.totals.ts";

/** Pictures per page of the strip. */
const PAGE = 12;
const GRID = "grid grid-cols-[repeat(auto-fill,minmax(7rem,1fr))] gap-3";

/** What the pictures take, as one sentence. */
export function picturesLine(s: StorageSummary): string {
  const t = DISK_SAY();
  const deleted = deletedTotals(s);
  const loose = { files: s.orphans.files + s.unreferenced.files, bytes: s.orphans.bytes + s.unreferenced.bytes };
  return `${[
    s.live.files > 0 ? t.live(s.live.files, fmtBytes(s.disk.bytes)) : t.noneInChats,
    ...(deleted.files > 0 ? [t.deleted(deleted.files, fmtBytes(deleted.bytes), s.trashKeepDays)] : []),
    ...(s.heldByTrashedChats.files > 0 ? [t.held(s.heldByTrashedChats.files, fmtBytes(s.heldByTrashedChats.bytes))] : []),
    ...(loose.files > 0 ? [t.loose(loose.files, fmtBytes(loose.bytes), s.orphanKeepDays)] : []),
  ].join(" · ")}.`;
}

/** One square picture with its size; with a chat that shows it, the whole tile opens that chat at the picture. */
export function PictureTile({ item }: { item: StorageItem }) {
  const [failed, setFailed] = useState(false);
  const t = DISK_SAY();
  const size = fmtBytes(item.bytes);
  const { ref } = item;
  const body = (
    <>
      <span className="relative block aspect-square w-full overflow-hidden rounded-md bg-muted">
        {failed
          ? <span role="img" aria-label={t.gonePicture} className="flex size-full items-center justify-center text-muted-foreground"><ImageOff aria-hidden className="size-6" /></span>
          : <img src={attachmentUrl(item.sha, "thumb")} alt={item.name ?? t.image} loading="lazy" decoding="async" onError={() => setFailed(true)} className="size-full object-cover" />}
        <span className="absolute top-1 left-1 rounded-sm bg-background px-1 text-xs font-medium tabular-nums">{size}</span>
        {ref && <span aria-hidden className="absolute inset-x-0 bottom-0 hidden bg-background/90 py-1 text-center text-xs group-hover:block group-focus-visible:block">{t.open}</span>}
      </span>
      <span className="mt-1 block truncate text-xs text-muted-foreground">{ref ? ref.title : t.unshown}</span>
    </>
  );
  return (
    <li className="min-w-0">
      {ref
        ? <a href={workspaceHref(ref.root, ref.managerId, { locate: locateParam(ref), ...REOPEN_PARAM })} aria-label={t.openName(ref.title, size)} title={ref.title} className="group block rounded-md focus-ring">{body}</a>
        : <div title={t.unshownName(size)}>{body}</div>}
    </li>
  );
}

const Placeholders = () => (
  <div role="status" aria-busy className={GRID}>
    <span className="sr-only">{DISK_SAY().loadingPictures}</span>
    {Array.from({ length: PAGE }, (_, i) => <SkeletonBar key={i} className="aspect-square w-full rounded-md" />)}
  </div>
);

interface StripProps { items: readonly StorageItem[]; loading: boolean; error: string | null; next: string | null; onMore: () => void; onRetry: () => void }

/** The grid with its loading, failure and Show more states. */
export function PictureStrip({ items, loading, error, next, onMore, onRetry }: StripProps) {
  const t = DISK_SAY();
  if (loading && !items.length) return <Placeholders />;
  return (
    <>
      {error && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">
          {t.listFailed(error)}
          <Button size="xs" variant="outline" onClick={onRetry} className={TAP}>{t.retry}</Button>
        </p>
      )}
      {items.length > 0 && <ul className={GRID}>{items.map((it) => <PictureTile key={it.sha} item={it} />)}</ul>}
      {next !== null && <Button size="xs" variant="outline" disabled={loading} onClick={onMore} className={`w-fit ${TAP}`}>{t.showMore}</Button>}
    </>
  );
}

function Strip({ tick }: { tick: number }) {
  const list = usePaged((cursor) => storageItems({ cursor, limit: PAGE }), tick);
  return <PictureStrip items={list.items} loading={list.loading} error={list.error} next={list.next} onMore={list.more} onRetry={list.reload} />;
}

interface Props {
  summary: StorageSummary | null; readOnly: boolean; busy: boolean; now: number; tick: number;
  onEmptyDeleted: () => void; onCleanOlder: () => void;
  /** Privacy mode, when the caller knows it; otherwise the section reads it. */
  privacy?: boolean;
}

/** The biggest pictures as thumbnails, what they take, and their clean-ups. */
export function PicturesSection({ summary, readOnly, busy, now, tick, onEmptyDeleted, onCleanOlder, privacy }: Props) {
  const t = DISK_SAY();
  const live = useApi<{ on: boolean }>("/api/privacy", {}, tick);
  // Unknown is not "off": nothing is drawn until it is known, and a failed read keeps the pictures hidden.
  const hidden = privacy ?? live.data?.on ?? (live.error ? true : undefined);
  const empty = summary !== null && summary.disk.files === 0 && summary.live.files === 0;
  const shown = summary !== null && hidden === false && !empty;
  const more: CardMenuItem[] = [];
  if (shown && !readOnly) {
    more.push({ label: t.older, disabled: busy, onClick: onCleanOlder });
    if (deletedTotals(summary).files > 0) more.push({ label: t.emptyDeleted, disabled: busy, onClick: onEmptyDeleted });
  }
  return (
    <div id="machine-pictures" className="min-w-0 scroll-mt-16">
      <Panel icon={Image} title={t.pictures}action={<CardActions moreLabel={t.picturesMore} more={more} />}>
        {hidden ? <p className="text-sm text-muted-foreground">{privacyHidden()}</p>
          : summary === null || hidden === undefined ? <Placeholders />
          : empty ? <p className="text-sm text-muted-foreground">{t.noPictures}</p>
          : (
            <>
              <p className="text-xs text-muted-foreground">{picturesLine(summary)}</p>
              <Strip tick={tick} />
              {summary.live.files > 0 && (
                <>
                  <Fold title={t.byProject} className="rounded-md bg-foreground/[0.04]">
                    <div className="px-3 py-1"><GroupsList now={now} tick={tick} /></div>
                  </Fold>
                  <p className="text-xs text-muted-foreground">{t.oneByOne}</p>
                </>
              )}
            </>
          )}
      </Panel>
    </div>
  );
}
