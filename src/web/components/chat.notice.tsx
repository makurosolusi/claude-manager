import { useContext, useId, useState, type ReactNode } from "react";
import { ArrowRightLeft, Bell, CalendarClock, ChevronDown, Gauge, GitCompare, Info, MessageSquare, Moon, Plug, RefreshCw, RotateCw, SquareCheck, Timer, TriangleAlert, type LucideIcon } from "lucide-react";
import { words } from "../../lang/lang.ts";
import type { Topic } from "../../board/board.types.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import { RelativeTime } from "@/components/relative.time.tsx";
import { TopicTag, topicOfStep, useOpenButton } from "@/components/topic.tag.tsx";
import { FileIcon } from "@/components/workspace.file.icon.tsx";
import { CopyText, Prose } from "@/components/workspace.message.tsx";
import { Face } from "@/components/workspace.team.tsx";
import { PathContext } from "@/lib/chat.paths.context.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { normalizeInlineLists } from "@/lib/markdown.lists.ts";
import { NOTICE_SAY, noticeViews, titleHelper, type NoticeHelper, type NoticeKind, type NoticeView } from "@/lib/notice.view.ts";
import { projectPath } from "@/lib/project.path.ts";
import { middleEllipsis } from "@/lib/workspace.mention.ts";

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
const CHIP = "inline-flex h-6.5 max-w-full min-w-0 items-center gap-1.5 rounded-md bg-foreground/[0.06] px-1.5 text-xs";
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
// On touch the 44 px area is invisible and reaches mostly upwards, over text: 4 px down, so it never meets the next target.
const CHIP_BUTTON = `${CHIP} relative ${FOCUS} hover:bg-accent max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-top-[15px] max-sm:after:-bottom-[5px] max-sm:after:content-['']`;
const QUIET_BUTTON = `min-h-6 w-fit rounded-sm text-xs font-medium text-muted-foreground ${FOCUS} hover:text-foreground max-sm:min-h-11`;
/** As high as its text, so the footer keeps one baseline; the area around it takes the tap, mostly downwards. */
const DETAILS_BUTTON = `relative inline-flex shrink-0 items-center gap-1 rounded-sm font-medium ${FOCUS} hover:text-foreground after:absolute after:-inset-x-2 after:-inset-y-1 after:content-[''] max-sm:after:-bottom-6 max-[22.5rem]:h-4 max-[22.5rem]:self-center max-[22.5rem]:after:-inset-x-2.5`;
const FILE_NAME_MAX = 28;
/** An unknown text past this many characters or lines starts folded to about four lines. */
const NOTE_MAX_CHARS = 240;
const NOTE_MAX_LINES = 4;

/** A long text folded to a few lines behind Show more. */
export function Folded({ long, height = "max-h-28", children }: { long: boolean; height?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className={long && !open ? `${height} overflow-hidden [mask-image:linear-gradient(to_bottom,black_60%,transparent)]` : undefined}>{children}</div>
      {long && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={QUIET_BUTTON}>{open ? SAY().less : SAY().more}</button>}
    </>
  );
}

/** A body over this many characters or lines starts folded. */
export const isLong = (text: string): boolean => text.length > 600 || text.split("\n").length > 10;

/** `inline`: the chip is the first word of a title, so it is named by the role alone and the sentence reads whole. */
function Helper({ helper, ctx, inline }: { helper: NoticeHelper; ctx?: NoticeCtx; inline?: boolean }) {
  const known = helper.id ? ctx?.workers?.find((w) => w.taskId === helper.id || w.agentId?.startsWith(helper.id!)) : undefined;
  const inner = <><Face role={known?.type ?? helper.role} size={18} /><span className="min-w-0 truncate">{helper.role}</span></>;
  const place = inline ? " -my-[3px] align-middle" : "";
  const card = known && { "data-card": "helper", "data-card-value": known.taskId };
  if (!known || !ctx?.onOpenWorker) return <span {...card} className={`${CHIP}${place}`}>{inner}</span>;
  const name = SAY().open(helper.role);
  return <button type="button" onClick={() => ctx.onOpenWorker!(known.taskId)} {...card} {...(inline ? { title: name } : { "aria-label": name })} className={`${CHIP_BUTTON}${place}`}>{inner}</button>;
}

function FileChip({ path, hidePaths }: { path: string; hidePaths?: boolean }) {
  const { root, onOpenFile } = useContext(PathContext);
  const name = path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
  const inner = <><FileIcon name={name} /><span className="min-w-0 truncate">{middleEllipsis(name, FILE_NAME_MAX)}</span></>;
  const title = hidePaths ? name : path;
  const inProject = projectPath(path, root);
  if (!onOpenFile || inProject === null) return <span title={title} className={CHIP}>{inner}</span>;
  return <button type="button" title={title} aria-label={name} onClick={() => onOpenFile(inProject)} className={CHIP_BUTTON}>{inner}</button>;
}

function TaskChip({ id, ctx }: { id: number; ctx?: NoticeCtx }) {
  const topic = topicOfStep(ctx?.topics, `T-${id}`);
  const button = useOpenButton(topic, ctx?.hidePaths);
  const inner = topic ? <TopicTag topic={topic} hidePaths={ctx?.hidePaths} /> : `T-${id}`;
  return button ? <button {...button} className={`${CHIP_BUTTON} cursor-pointer`}>{inner}</button> : <span className={CHIP}>{inner}</span>;
}

function Row({ view, at, ctx }: { view: NoticeView; at: string | null; ctx?: NoticeCtx }) {
  const t = SAY();
  const Icon = ICONS[view.icon ?? view.kind];
  const [open, setOpen] = useState(false);
  const panel = useId();
  const named = titleHelper(view);
  const helpers = named ? [] : (view.helpers ?? []);
  const things = helpers.length || view.files?.length || view.tasks?.length;
  const details = !view.body && !view.plain;
  return (
    <div data-kind={view.kind} className="group/reply flex min-w-0 gap-2.5 py-2.5 first:pt-0 last:pb-0">
      <span aria-hidden className={`inline-flex size-7 shrink-0 items-center justify-center rounded-full ${TONE_CLASSES[view.tone].badge}`}><Icon className="size-4" /></span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex min-w-0 flex-col gap-1 pt-1">
          {named
            ? <p className="text-sm font-medium break-words"><Helper helper={named} ctx={ctx} inline />{view.title.slice(named.role.length)}</p>
            : <p title={view.title} className="line-clamp-2 text-sm font-medium break-words">{view.title}</p>}
          {view.line && <p className="line-clamp-3 text-[13px] break-words text-muted-foreground">{view.line}</p>}
          {view.body && (
            <div className="min-w-0 text-muted-foreground [&_.flex-col]:text-[13px] [&_.flex-col]:leading-5">
              <Folded long={view.body.length > NOTE_MAX_CHARS || view.body.split("\n").length > NOTE_MAX_LINES} height="max-h-20"><Prose quiet text={normalizeInlineLists(view.body)} /></Folded>
            </div>
          )}
        </div>
        {!!things && (
          <div className="flex min-w-0 flex-wrap items-center gap-1.5 max-sm:gap-y-[18px]">
            {helpers.map((h, i) => <Helper key={i} helper={h} ctx={ctx} />)}
            {view.files?.map((f) => <FileChip key={f} path={f} hidePaths={ctx?.hidePaths} />)}
            {view.tasks?.map((id) => <TaskChip key={id} id={id} ctx={ctx} />)}
          </div>
        )}
        <div className="flex min-w-0 items-baseline justify-between gap-2 text-xs leading-4 text-muted-foreground">
          <p className="flex min-w-0 items-baseline">
            <span className="truncate">{view.forYou ? t.forYou : NOTICE_SAY().forManager}</span>
            {at && <span className="shrink-0 whitespace-pre"> · <RelativeTime iso={at} clock /></span>}
          </p>
          {details && (
            <button type="button" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)} className={DETAILS_BUTTON}>
              <span className="max-[22.5rem]:sr-only">{t.details}</span><ChevronDown aria-hidden className={`size-3.5 self-center ${open ? "rotate-180" : ""}`} />
            </button>
          )}
          {view.body && <span className="-my-2 flex shrink-0 self-center max-sm:-my-3.5"><CopyText text={view.raw} label={t.copy} /></span>}
        </div>
        {details && (
          // `data-last`: the copy button stays visible here, with no hover needed.
          <div id={panel} hidden={!open} data-last className="group/reply flex min-w-0 items-start gap-1 rounded-md bg-muted/50 p-2">
            <p className="max-h-60 min-w-0 flex-1 overflow-auto text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">{view.raw}</p>
            <CopyText text={view.raw} label={t.copy} />
          </div>
        )}
      </div>
    </div>
  );
}

/** The app's notices of one text, one row each, in plain words; the original waits under Details. */
export function NoticeCard({ text, at, ctx }: { text: string; at: string | null; ctx?: NoticeCtx }) {
  return (
    <article aria-label={SAY().region} className="flex min-w-0 flex-col rounded-xl bg-card px-3.5 py-3 max-[22.5rem]:px-2.5 motion-safe:transition-[opacity,translate] motion-safe:duration-200 starting:opacity-0 motion-safe:starting:translate-y-1">
      {noticeViews(text).map((view, i) => <Row key={i} view={view} at={at} ctx={ctx} />)}
    </article>
  );
}
