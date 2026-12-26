import { useEffect, useState } from "react";
import { BookOpen, ChevronLeft, FolderX, Sparkles, SquareArrowOutUpRight } from "lucide-react";
import { BRAIN_SECTIONS, type BrainListRow, type BrainSectionId } from "../../brain/brain.types.ts";
import { HostDown } from "@/components/manager.session.states.tsx";
import { MemoryArchive, MemorySections } from "@/components/memory.sections.tsx";
import { MemoryWorktrees } from "@/components/memory.worktrees.tsx";
import { Toast } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import { costLine, isEmptyBrain } from "@/lib/brain.model.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { useMemoryDetail } from "@/lib/memory.actions.ts";
import { isTyping, memoryHref } from "@/lib/memory.model.ts";
import { useNow } from "@/lib/now.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    back: "Back to all projects", project: "Project", missing: "Folder missing", mirroredTip: "A copy of this brain sits in Claude Code's auto memory, so Claude sees it outside claude-manager too.", mirrored: "Mirrored to Claude auto-memory",
    open: "Open in Workspace", undo: "Undo", stale: "Changed elsewhere since this page loaded it.", reload: "Reload", loading: "Loading notes…", noBrain: "There is no brain with this key.",
    loadFailed: (name: string, why: string) => `Couldn't load the notes of ${name}: ${why}`, empty: "No notes here yet. Managers fill this in as they work on the project", emptyAdd: "; press n or Add to write the first one yourself.", add: "Add",
  },
  {
    back: "Kembali ke semua proyek", project: "Proyek", missing: "Folder tidak ada", mirroredTip: "Salinan catatan ini juga dipakai Claude Code, jadi Claude melihatnya di luar claude-manager.", mirrored: "Disalin ke Claude Code",
    open: "Buka di Workspace", undo: "Batalkan", stale: "Sudah diubah di tempat lain sejak halaman ini memuatnya.", reload: "Muat ulang", loading: "Memuat catatan…", noBrain: "Tidak ada ingatan dengan kunci ini.",
    loadFailed: (name, why) => `Tidak bisa memuat catatan ${name}: ${why}`, empty: "Belum ada catatan. Manager mengisinya sambil mengerjakan proyek", emptyAdd: "; tekan n atau Tambah untuk menulis yang pertama.", add: "Tambah",
  },
);

const BADGE ="inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5 text-xs";
const BACK = "inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-surface-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring md:hidden";

/** The back arrow that turns the stacked phone layout back into the list. */
export const BackToList = () => <a href={memoryHref()} aria-label={SAY().back} className={BACK}><ChevronLeft aria-hidden className="size-5" /></a>;

interface Props {
  brainKey: string;
  /** The project's list row (name, path, worktrees); absent for a key the list doesn't hold. */
  row: BrainListRow | undefined;
  readOnly: boolean;
  params: URLSearchParams;
  refresh: number;
  onListChanged: () => void;
}

/** The right pane: one project's brain as section cards, its worker worktrees and its archive. */
export function MemoryDetail({ brainKey, row, readOnly, params, refresh, onListChanged }: Props) {
  const now = useNow();
  const d = useMemoryDetail(brainKey, undefined, undefined, refresh);
  const [composing, setComposing] = useState<BrainSectionId | null>(null);
  const focusSection = params.get("s");
  const focusNote = params.get("n");
  const ready = d.load.state === "ready";

  useEffect(() => setComposing(null), [brainKey]);
  // `n`: a new note in the linked section (Open tasks by default).
  useEffect(() => {
    if (readOnly) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "n" || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target) || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      const s = BRAIN_SECTIONS.find((x) => x === focusSection) ?? "tasks";
      setComposing(s);
      document.getElementById(`section-${s}`)?.scrollIntoView({ block: "nearest" });
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [readOnly, focusSection]);
  // A deep link lands on its note (or section) once the brain is in.
  useEffect(() => {
    if (!ready) return;
    const el = document.getElementById(focusNote ? `note-${focusNote}` : focusSection ? `section-${focusSection}` : "");
    el?.scrollIntoView({ block: "center" });
    el?.focus({ preventScroll: true });
  }, [ready, focusNote, focusSection, brainKey]);

  const t = SAY();
  const name = row?.name ?? t.project;
  const path = row?.path;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <header className="flex min-w-0 items-start gap-1">
        <BackToList />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 className="truncate text-lg font-semibold tracking-[-0.01em]">{name}</h2>
          {path && <p className="truncate font-mono text-xs text-muted-foreground" title={path}>{path}</p>}
          <div className="flex flex-wrap items-center gap-1.5">
            {row?.missing && <span className={`${BADGE} border-tone-warning-border bg-tone-warning-bg text-tone-warning-fg`}><FolderX aria-hidden className="size-3" />{t.missing}</span>}
            {row?.mirrored && <span className={`${BADGE} text-muted-foreground`} title={t.mirroredTip}><Sparkles aria-hidden className="size-3" />{t.mirrored}</span>}
            {ready && d.load.state === "ready" && <span className="text-xs text-muted-foreground tabular-nums">{costLine(d.load.view, now)}</span>}
          </div>
        </div>
        {path && !row?.missing && (
          <a href={hashHref("/workspace", { root: path })} className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium outline-hidden hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring max-sm:min-h-11">
            <SquareArrowOutUpRight aria-hidden className="size-3.5" /><span className="max-sm:sr-only">{t.open}</span>
          </a>
        )}
      </header>
      {d.notice && (
        <Toast tone="success" onClose={d.closeNotice} wide>
          <span className="inline-flex flex-wrap items-center gap-2">{d.notice.text}{d.notice.undo && <Button size="xs" variant="outline" onClick={() => { d.notice?.undo?.(); d.closeNotice(); }}>{t.undo}</Button>}</span>
        </Toast>
      )}
      {d.stale && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-tone-warning-border bg-tone-warning-bg p-3 text-sm text-tone-warning-fg">
          <span className="min-w-0 flex-1">{t.stale}</span>
          <Button size="sm" variant="outline" onClick={d.reload}>{t.reload}</Button>
        </div>
      )}
      {d.error && <p role="alert" className="text-sm break-words text-tone-danger-fg">{d.error}</p>}
      {d.load.state === "loading" && <p role="status" className="text-sm text-muted-foreground">{t.loading}</p>}
      {d.load.state === "host-down" && <HostDown cause={d.load.message} stoppedByOwner={d.load.stoppedByOwner} canStart={!readOnly} onStarted={d.reload} />}
      {d.load.state === "none" && <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">{t.noBrain}</p>}
      {d.load.state === "error" && <p role="alert" className="text-sm break-words text-tone-danger-fg">{t.loadFailed(name, d.load.message)}</p>}
      {d.load.state === "ready" && (
        <>
          {isEmptyBrain(d.load.view.sections) && (
            <p className="flex items-start gap-2 rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
              <BookOpen aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span className="min-w-0 flex-1">{t.empty}{readOnly ? "." : t.emptyAdd}</span>
              {!readOnly && !composing && <Button size="sm" variant="outline" className="shrink-0 max-sm:min-h-11" onClick={() => setComposing(BRAIN_SECTIONS.find((x) => x === focusSection) ?? "tasks")}>{t.add}</Button>}
            </p>
          )}
          {row && <MemoryWorktrees row={row} readOnly={readOnly} d={d} onChanged={onListChanged} />}
          <MemorySections sections={d.load.view.sections} readOnly={readOnly} focusSection={focusSection} focusNote={focusNote} composing={composing} onCompose={setComposing} d={d} />
          <MemoryArchive items={d.archive?.items ?? null} total={d.archive?.total} more={d.moreArchive} />
        </>
      )}
    </div>
  );
}
