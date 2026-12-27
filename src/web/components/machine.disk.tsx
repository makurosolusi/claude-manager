import { useState } from "react";
import { ArrowDown, ChevronRight, HardDrive, RefreshCw, TriangleAlert } from "lucide-react";
import { LineMark } from "@/components/settings.mark.tsx";
import type { CleanupId, ProjectUsage, TrashBatch, TrashView, UsageRow, UsageView } from "../../server/machine.types.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { CopyButton } from "@/components/agent.copy.tsx";
import { TAP } from "@/components/claude.ui.tsx";
import { CardActions, type CardMenuItem } from "@/components/card.actions.tsx";
import { LegendDot, SHARE_COLORS, ShareBar, ShareHighlightProvider, useShareHighlight } from "@/components/machine.share.bar.tsx";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Fold } from "@/components/ui/fold.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt, fmtRelative, fmtTime } from "@/lib/format.ts";
import { DISK_SAY } from "@/lib/machine.disk.words.ts";
import { diskParts, diskShares, type DiskPart, type DiskVolume, type MachineFacts } from "@/lib/machine.judge.ts";
import { daysLeft, fmtBytes } from "@/lib/machine.ts";
import { SMART_SAY } from "@/lib/machine.smart.words.ts";
import { MACHINE_SAY } from "@/lib/machine.words.ts";
import { privacyHidden } from "@/lib/privacy.ts";

const FIRST_PROJECTS = 10;
const PCT = 100;

interface Props {
  facts: MachineFacts; readOnly: boolean; busy: boolean; now: number; scanning: boolean;
  onScan: () => void; onClean: (item: CleanupId) => void; onRestore: (batch: string) => void; onEmpty: (batch: string) => void; onJumpToPictures: () => void;
  /** A source that could not be read; without it a null fact counts as still loading. */
  failed?: Partial<Record<"usage" | "trash", { error: string; retry: () => void }>>;
}

function Unread({ text, retry }: { text: string; retry: () => void }) {
  return (
    <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">
      <TriangleAlert aria-hidden className="size-3.5 shrink-0" />{text}
      <Button size="xs" variant="outline" onClick={retry} className={TAP}>{DISK_SAY().retry}</Button>
    </p>
  );
}

/** `-Users-me-Projects-my-app` reads as `my-app`: the folder name without the home and the usual code folder. */
export const projectFolder = (slug: string): string =>
  slug.replace(/^-(?:Users|home)-[^-]+(?=-|$)/, "").replace(/^-(?:(?:Projects|projects|Documents|code|dev|src|work|repos)-)?/, "") || "~";

const isTempProject = (slug: string): boolean => /^-(?:private|tmp|var)-/.test(slug);

/** The projects, real folders before temporary ones, biggest first within each. */
export function ProjectList({ projects, now, initial = FIRST_PROJECTS }: { projects: readonly ProjectUsage[]; now: number; initial?: number }) {
  const [all, setAll] = useState(false);
  if (!projects.length) return null;
  const t = DISK_SAY();
  const sorted = [...projects].sort((a, b) => Number(isTempProject(a.slug)) - Number(isTempProject(b.slug)) || b.bytes - a.bytes);
  return (
    <div className="flex flex-col gap-1">
      <h4 className="text-xs font-medium text-muted-foreground">{t.projects}</h4>
      <ul className="flex flex-col gap-1">
        {(all ? sorted : sorted.slice(0, initial)).map((p) => (
          <li key={p.slug} className="flex items-baseline gap-3 py-1.5">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm" title={p.path_display}>{projectFolder(p.slug)}</span>
              <span className="block text-xs text-muted-foreground">{t.sessions(p.sessions)} · {fmtRelative(p.newestAt, now)}</span>
            </span>
            <span className="shrink-0 text-xs tabular-nums">{fmtBytes(p.bytes)}</span>
          </li>
        ))}
      </ul>
      {!all && sorted.length > initial && <Button size="xs" variant="link" onClick={() => setAll(true)} className={cn("w-fit px-0", TAP)}>{t.allProjects(sorted.length)}</Button>}
    </div>
  );
}

/** The path of a part that may be shown and copied: none for temporary folders. */
const pathOf = (row: UsageRow | undefined): string | null => (row && row.group !== "temp" && row.path_display ? row.path_display : null);

/** What an opened part says: where it is, how many files, and for chat history the projects. */
export function PartDetail({ part, projects, hidden, now }: { part: DiskPart; projects: readonly ProjectUsage[]; hidden: boolean; now: number }) {
  const t = DISK_SAY();
  const row = part.rows[0];
  if (!row) return null;
  const path = pathOf(row);
  return (
    <div className="flex flex-col gap-2 border-l pl-3 pb-2">
      {hidden ? <p className="text-xs text-muted-foreground">{privacyHidden()}</p> : path && (
        <p className="flex items-center gap-1">
          <span className="min-w-0 flex-1 font-mono text-xs break-all text-muted-foreground">{path}</span>
          <CopyButton text={path} label={t.copyPath} />
        </p>
      )}
      <p className="text-xs text-muted-foreground">{t.files(fmtInt(row.files))}{row.partial && ` · ${t.partialPart}`}</p>
      {!hidden && part.id === "transcripts" && <ProjectList projects={projects} now={now} />}
    </div>
  );
}

interface PartProps { part: DiskPart; max: number; projects: readonly ProjectUsage[]; hidden: boolean; readOnly: boolean; busy: boolean; now: number; onClean: (item: CleanupId) => void; onJumpToPictures: () => void }

function PartRow({ part, max, projects, hidden, readOnly, busy, now, onClean, onJumpToPictures }: PartProps) {
  const [open, setOpen] = useState(false);
  const t = DISK_SAY();
  const pictures = part.id === "pictures";
  const path = hidden ? null : pathOf(part.rows[0]);
  const more: CardMenuItem[] = [];
  const item = part.cleanup;
  if (!readOnly && item && part.reclaimBytes > 0) more.push({ label: t.cleanUp(fmtBytes(part.reclaimBytes)), disabled: busy, onClick: () => onClean(item) });
  if (path) more.push({
    label: t.copyPath,
    // A refused clipboard opens the row, where the path and its copy button (which says so) are.
    onClick: () => void navigator.clipboard.writeText(path).catch((e: unknown) => { console.warn(`copy path of ${part.id} failed`, e); setOpen(true); }),
  });
  const Mark = pictures ? ArrowDown : ChevronRight;
  return (
    <li data-part={part.id} className="flex flex-col">
      <div className="flex items-center gap-2">
        <button type="button" onClick={pictures ? onJumpToPictures : () => setOpen(!open)} aria-expanded={pictures ? undefined : open} title={pictures ? t.jump : undefined}
          className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md py-2 text-left focus-ring hover:bg-muted/50">
          <Mark aria-hidden className={cn("size-4 shrink-0 text-muted-foreground motion-safe:transition-transform", open && "rotate-90")} />
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline justify-between gap-3">
              <span className="min-w-0 text-sm">{part.name}</span>
              <span className="shrink-0 text-xs tabular-nums">{fmtBytes(part.bytes)}</span>
            </span>
            {part.about && <span className="block text-xs text-muted-foreground">{part.about}</span>}
            <span aria-hidden className="mt-1 block h-1 overflow-hidden rounded-full bg-muted">
              <span className="block h-full rounded-full bg-muted-foreground/50" style={{ width: `${max > 0 ? (part.bytes / max) * PCT : 0}%` }} />
            </span>
          </span>
        </button>
        <span className="flex w-8 shrink-0 justify-end"><CardActions moreLabel={t.more(part.name)} more={more} /></span>
      </div>
      {open && <PartDetail part={part} projects={projects} hidden={hidden} now={now} />}
    </li>
  );
}

function Legend({ id, color, label, bytes }: { id: string; color: string; label: string; bytes: number }) {
  const { active, props } = useShareHighlight(id);
  return (
    <li className={cn("flex items-center gap-1.5 rounded px-1 text-xs", active && "bg-muted")} {...props}>
      <LegendDot color={color} />
      <span>{label}</span>
      <span className="tabular-nums text-muted-foreground">{fmtBytes(bytes)}</span>
    </li>
  );
}

const volumeName = (mount: string): string => (mount === "/" ? DISK_SAY().mainDisk : mount.split(/[\\/]/).filter(Boolean).at(-1) ?? mount);

function Volume({ volume, several }: { volume: DiskVolume; several: boolean }) {
  const t = DISK_SAY();
  const colors = { ours: SHARE_COLORS[0], rest: SHARE_COLORS[4], free: "var(--muted)" };
  const free = volume.shares.find((s) => s.id === "free")?.bytes ?? 0;
  const name = several ? volumeName(volume.mount) : t.disk;
  return (
    <ShareHighlightProvider>
      <div className="flex flex-col gap-2" data-volume={volume.mount}>
        <p className="text-sm">{several && <span className="font-medium">{name} · </span>}{t.freeOf(fmtBytes(free), fmtBytes(volume.totalBytes))}</p>
        <ShareBar label={t.barLabel(name)} parts={volume.shares.filter((s) => s.id !== "free" && s.bytes > 0).map((s) => ({ id: s.id, label: s.label, pct: s.pct, color: colors[s.id], text: fmtBytes(s.bytes) }))} />
        <ul className="flex flex-wrap gap-x-3 gap-y-1">
          {volume.shares.map((s) => <Legend key={s.id} id={s.id} color={colors[s.id]} label={s.label} bytes={s.bytes} />)}
        </ul>
      </div>
    </ShareHighlightProvider>
  );
}

interface TrashProps { view: TrashView; readOnly: boolean; busy: boolean; now: number; onRestore: (batch: string) => void; onEmpty: (batch: string) => void }

const daysOf = (b: TrashBatch, view: TrashView, now: number) => Math.min(daysLeft(b.expiresAt, now), view.retentionDays);

function Batch({ batch, view, readOnly, busy, now, onRestore, onEmpty }: TrashProps & { batch: TrashBatch }) {
  const t = DISK_SAY();
  const parts: Partial<Record<string, { name: string }>> = SMART_SAY().part;
  const name = parts[batch.item]?.name ?? MACHINE_SAY().itemLabel[batch.item] ?? batch.item;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
      <span className="min-w-0 flex-1">
        <span className="block text-sm">{t.batch(name, fmtBytes(batch.bytes))}</span>
        {batch.attention
          ? <span className="block text-xs text-tone-warning-fg"><LineMark icon={TriangleAlert} small />{t.attention}: {batch.attention}</span>
          : <span className="block text-xs text-muted-foreground">{t.gone(daysOf(batch, view, now))}</span>}
      </span>
      {!readOnly && (
        <CardActions moreLabel={t.trashMore} more={[{ label: t.emptyBatch, disabled: busy, onClick: () => onEmpty(batch.id) }]}
          main={(batch.restorable || batch.attention) && <Button size="xs" variant="outline" disabled={busy} onClick={() => onRestore(batch.id)} className={TAP}>{t.restore}</Button>} />
      )}
    </li>
  );
}

/** The cleanup trash, only when it holds something. A batch that needs the owner is always listed. */
export function TrashLine(props: TrashProps) {
  const { view, readOnly, busy, now, onRestore, onEmpty } = props;
  const [open, setOpen] = useState(false);
  const t = DISK_SAY();
  if (!view.batches.length) return null;
  const lone = view.batches.length === 1 ? view.batches[0]! : null;
  const expiring = view.batches.filter((b) => !b.attention).map((b) => daysOf(b, view, now));
  const listed = lone ? view.batches.filter((b) => b.attention) : view.batches.filter((b) => open || b.attention);
  return (
    <div className="flex flex-col pt-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="min-w-0 flex-1 text-sm">{t.trash} · <span className="tabular-nums">{fmtBytes(view.totalBytes)}</span>{expiring.length > 0 && `, ${t.gone(Math.min(...expiring))}`}</p>
        {!lone && <Button size="xs" variant="ghost" aria-expanded={open} onClick={() => setOpen(!open)} className={TAP}>{open ? t.hideBatches : t.showBatches(view.batches.length)}</Button>}
        {!readOnly && !(lone && lone.attention) && (
          <CardActions moreLabel={t.trashMore} more={[{ label: t.empty, disabled: busy, onClick: () => onEmpty("all") }]}
            main={lone?.restorable && <Button size="xs" variant="outline" disabled={busy} onClick={() => onRestore(lone.id)} className={TAP}>{t.restore}</Button>} />
        )}
      </div>
      {listed.length > 0 && <ul className="flex flex-col gap-1">{listed.map((b) => <Batch key={b.id} batch={b} {...props} />)}</ul>}
    </div>
  );
}

function Checked({ usage, scanning, readOnly, busy, now, onScan }: { usage: UsageView; scanning: boolean; readOnly: boolean; busy: boolean; now: number; onScan: () => void }) {
  const t = DISK_SAY();
  return (
    // The negative margin keeps the button from making this header taller than the Memory card's.
    <span className="-my-1 flex items-center gap-1.5 text-xs text-muted-foreground max-sm:-my-3 pointer-coarse:-my-3">
      {scanning
        ? <span role="status">{t.checking}</span>
        : usage.scannedAt && <time dateTime={usage.scannedAt} title={fmtTime(usage.scannedAt, now)}>{t.checked(fmtRelative(usage.scannedAt, now))}</time>}
      {!readOnly && (
        <Button size="icon-xs" variant="ghost" disabled={scanning || busy} onClick={onScan} aria-label={t.check} title={t.check} className="max-sm:size-11 pointer-coarse:size-11">
          {scanning ? <ActMark act="run" /> : <RefreshCw aria-hidden />}
        </Button>
      )}
    </span>
  );
}

/** The Disk section: a bar per volume, what fills the disk biggest first, and the cleanup trash. */
export function DiskSection({ facts, readOnly, busy, now, scanning, onScan, onClean, onRestore, onEmpty, onJumpToPictures, failed }: Props) {
  const t = DISK_SAY();
  const usage = facts.usage;
  const hidden = facts.apps?.privacy === true;
  const volumes = usage ? diskShares(facts.sys, usage, facts.pictures) : null;
  const measured = usage && usage.scannedAt !== null;
  const parts = measured ? diskParts(usage, facts.pictures) : null;
  const max = parts?.big[0]?.bytes ?? parts?.small[0]?.bytes ?? 0;
  const rows = (list: DiskPart[]) => list.map((p) => (
    <PartRow key={p.id} part={p} max={max} projects={usage!.projects} hidden={hidden} readOnly={readOnly} busy={busy} now={now} onClean={onClean} onJumpToPictures={onJumpToPictures} />
  ));
  return (
    <div id="machine-disk" className="@container min-w-0 scroll-mt-16">
      <Panel icon={HardDrive} title={t.disk}action={usage && <Checked usage={usage} scanning={scanning} readOnly={readOnly} busy={busy} now={now} onScan={onScan} />}>
        {!usage && (failed?.usage ? <Unread text={t.failedFirst(failed.usage.error)} retry={failed.usage.retry} /> : <Skeleton label={t.loading} rows={5} />)}
        {usage?.status === "error" && !scanning && (
          <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">
            <TriangleAlert aria-hidden className="size-3.5 shrink-0" />{(measured ? t.failed : t.failedFirst)(usage.error ?? MACHINE_SAY().unknownError)}
            {!readOnly && <Button size="xs" variant="outline" disabled={busy} onClick={onScan} className={TAP}>{t.retry}</Button>}
          </p>
        )}
        {usage?.partialReason && <p className="text-xs text-muted-foreground">{t.partial}</p>}
        {usage && !measured && scanning && <Skeleton label={t.checking} rows={5} />}
        {usage && !scanning && usage.status !== "error" && (!parts || (!parts.big.length && !parts.small.length)) && (
          <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            {t.nothing}
            {!readOnly && <Button size="xs" variant="outline" disabled={busy} onClick={onScan} className={TAP}>{t.checkNow}</Button>}
          </p>
        )}
        {volumes?.map((v) => <Volume key={v.mount} volume={v} several={volumes.length > 1} />)}
        {parts && parts.big.length > 0 && <ul className="flex flex-col gap-1">{rows(parts.big)}</ul>}
        {parts && parts.small.length > 0 && (
          <Fold title={t.small(parts.small.length, fmtBytes(parts.smallBytes))} className="rounded-md bg-foreground/[0.04]">
            <ul className="flex flex-col gap-1 px-2">{rows(parts.small)}</ul>
          </Fold>
        )}
        {failed?.trash && <Unread text={t.trashUnread(failed.trash.error)} retry={failed.trash.retry} />}
        {facts.trash && <TrashLine view={facts.trash} readOnly={readOnly} busy={busy} now={now} onRestore={onRestore} onEmpty={onEmpty} />}
      </Panel>
    </div>
  );
}
