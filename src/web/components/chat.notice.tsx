import { useContext, useState, type ReactNode } from "react";
import { ArrowRightLeft, Bell, CalendarClock, ChevronDown, Gauge, GitCompare, Info, MessageSquare, Moon, Plug, RefreshCw, RotateCw, SquareCheck, Timer, TriangleAlert, type LucideIcon } from "lucide-react";
import { words } from "../../lang/lang.ts";
import type { Topic } from "../../board/board.types.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import { RelativeTime } from "@/components/relative.time.tsx";
import { TopicTag, topicOfStep } from "@/components/topic.tag.tsx";
import { FileIcon } from "@/components/workspace.file.icon.tsx";
import { CopyText, Prose } from "@/components/workspace.message.tsx";
import { Face } from "@/components/workspace.team.tsx";
import { PathContext } from "@/lib/chat.paths.context.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { restartNoteWords, restartWords } from "@/lib/host.words.ts";
import { normalizeInlineLists } from "@/lib/markdown.lists.ts";
import { NOTICE_SAY, noticeViews, type NoticeHelper, type NoticeKind, type NoticeView } from "@/lib/notice.view.ts";

/** What a notice may use of the page: the chat's helpers and requests, so they are shown as things. */
export interface NoticeCtx {
  workers?: readonly WorkerView[] | null;
  onOpenWorker?: (taskId: string) => void;
  topics?: readonly Topic[];
  hidePaths?: boolean;
}

const SAY = words(
  { region: "Notice from claude-manager", forYou: "For you", details: "Details", copy: "Copy notice", more: "Show more", less: "Show less", open: (name: string) => `Open ${name}` },
  { region: "Pemberitahuan dari claude-manager", forYou: "Untuk Anda", details: "Rincian", copy: "Salin pemberitahuan", more: "Tampilkan lebih banyak", less: "Tampilkan lebih sedikit", open: (name) => `Buka ${name}` },
);

const ICONS: Record<NoticeKind | NonNullable<NoticeView["icon"]>, LucideIcon> = {
  clash: GitCompare, watch: Timer, reminder: Bell, connection: Plug, restarted: RefreshCw, owner: SquareCheck, job: CalendarClock,
  usage: Gauge, takeover: ArrowRightLeft, unknown: Info, loop: RotateCw, moon: Moon, check: SquareCheck, message: MessageSquare, crash: TriangleAlert,
};
const CHIP = "inline-flex min-h-6 max-w-full min-w-0 items-center gap-1.5 rounded-md border bg-muted/40 px-1.5 text-xs";
const CHIP_BUTTON = `${CHIP} outline-hidden hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11`;
const QUIET_BUTTON = "min-h-6 w-fit rounded-sm text-xs font-medium text-muted-foreground outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11";

/** A long text folded to a few lines behind Show more. */
export function Folded({ long, children }: { long: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className={long && !open ? "max-h-28 overflow-hidden [mask-image:linear-gradient(to_bottom,black_60%,transparent)]" : undefined}>{children}</div>
      {long && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={QUIET_BUTTON}>{open ? SAY().less : SAY().more}</button>}
    </>
  );
}

/** A body over this many characters or lines starts folded. */
export const isLong = (text: string): boolean => text.length > 600 || text.split("\n").length > 10;

function Helper({ helper, ctx }: { helper: NoticeHelper; ctx?: NoticeCtx }) {
  const known = helper.id ? ctx?.workers?.find((w) => w.taskId === helper.id || w.agentId?.startsWith(helper.id!)) : undefined;
  const inner = <><Face role={known?.type ?? helper.role} size={18} /><span className="min-w-0 truncate">{helper.role}</span></>;
  if (!known || !ctx?.onOpenWorker) return <span className={CHIP}>{inner}</span>;
  return <button type="button" onClick={() => ctx.onOpenWorker!(known.taskId)} aria-label={SAY().open(helper.role)} className={CHIP_BUTTON}>{inner}</button>;
}

function FileChip({ path, hidePaths }: { path: string; hidePaths?: boolean }) {
  const { onOpenFile } = useContext(PathContext);
  const name = path.split("/").filter(Boolean).at(-1) ?? path;
  const inner = <><FileIcon name={name} /><span className="min-w-0 truncate">{name}</span></>;
  const title = hidePaths ? name : path;
  if (!onOpenFile) return <span title={title} className={CHIP}>{inner}</span>;
  return <button type="button" title={title} onClick={() => onOpenFile(path)} className={CHIP_BUTTON}>{inner}</button>;
}

function TaskChip({ id, ctx }: { id: number; ctx?: NoticeCtx }) {
  const topic = topicOfStep(ctx?.topics, `T-${id}`);
  return <span className={CHIP}>{topic ? <TopicTag topic={topic} hidePaths={ctx?.hidePaths} /> : `T-${id}`}</span>;
}

function Row({ view, at, ctx }: { view: NoticeView; at: string | null; ctx?: NoticeCtx }) {
  const t = SAY();
  const Icon = ICONS[view.icon ?? view.kind];
  const body = view.title ? null : restartWords(restartNoteWords(view.raw.replace(/^\[claude-manager\] /, "")));
  const things = view.helpers?.length || view.files?.length || view.tasks?.length;
  return (
    <div data-kind={view.kind} className="group/reply flex min-w-0 gap-2.5 py-2.5 first:pt-0 last:pb-0">
      <span aria-hidden className={`inline-flex size-7 shrink-0 items-center justify-center rounded-full border ${TONE_CLASSES[view.tone].badge}`}><Icon className="size-4" /></span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-start gap-x-2">
          {view.title
            ? <p title={view.title} className="line-clamp-2 min-w-0 flex-1 basis-48 pt-0.5 text-sm font-medium break-words">{view.title}</p>
            : <div className="min-w-0 flex-1 basis-48 text-sm"><Folded long={isLong(body!)}><Prose text={normalizeInlineLists(body!)} /></Folded></div>}
          <span className="ml-auto flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
            <RelativeTime iso={at} />
            <CopyText text={view.raw} label={t.copy} />
          </span>
        </div>
        {view.line && <p className="line-clamp-3 text-[13px] break-words text-muted-foreground">{view.line}</p>}
        {!!things && (
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {view.helpers?.map((h, i) => <Helper key={i} helper={h} ctx={ctx} />)}
            {view.files?.map((f) => <FileChip key={f} path={f} hidePaths={ctx?.hidePaths} />)}
            {view.tasks?.map((id) => <TaskChip key={id} id={id} ctx={ctx} />)}
          </div>
        )}
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-x-3">
          <p className="pt-1 text-xs text-muted-foreground">{view.forYou ? t.forYou : NOTICE_SAY().forManager}</p>
          {view.title && !view.plain && (
            <details className="group/details ml-auto min-w-0 text-right open:basis-full">
              <summary className={`${QUIET_BUTTON} ml-auto inline-flex cursor-pointer list-none items-center gap-1 [&::-webkit-details-marker]:hidden`}>{t.details}<ChevronDown aria-hidden className="size-3.5 group-open/details:rotate-180" /></summary>
              <p className="mt-1 max-h-60 overflow-auto rounded-md bg-muted/50 p-2 text-left text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{view.raw}</p>
            </details>
          )}
        </div>
      </div>
    </div>
  );
}

/** The app's notices of one text, one row each, in plain words; the original waits under Details. */
export function NoticeCard({ text, at, ctx }: { text: string; at: string | null; ctx?: NoticeCtx }) {
  return (
    <article aria-label={SAY().region} className="flex min-w-0 flex-col divide-y rounded-xl border bg-card px-3.5 py-3 motion-safe:transition-[opacity,translate] motion-safe:duration-200 starting:opacity-0 motion-safe:starting:translate-y-1">
      {noticeViews(text).map((view, i) => <Row key={i} view={view} at={at} ctx={ctx} />)}
    </article>
  );
}
