import { MessageSquare, PanelRightOpen } from "lucide-react";
import type { WorkerView } from "../../host/workers.types.ts";
import type { DivisionView } from "../../server/divisions.types.ts";
import type { HealthItem } from "../../server/managers.types.ts";
import { FaceStack } from "@/components/face.stack.tsx";
import { StatusMark } from "@/components/status.pill.tsx";
import { costText, ReasonLine } from "@/components/managers.cells.tsx";
import type { Ask } from "@/components/managers.dialogs.tsx";
import { RowMenu } from "@/components/managers.row.menu.tsx";
import { LIST_SAY, SENTENCE_SAY } from "@/components/managers.page.words.ts";
import { teamOf } from "@/components/managers.persona.ts";
import { ManagerCell, SourceBadge, TeamChip, TerminalMenu } from "@/components/managers.unified.cells.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { notChecked } from "@/components/workspace.team.tsx";
import { cn } from "@/lib/cn.ts";
import { useSeen } from "@/lib/home.workers.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import type { ContinueOpts } from "@/lib/continue.session.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { UNCHECKED_ICON } from "@/lib/icon.map.ts";
import type { OtherRow } from "@/lib/managers.attention.ts";
import { reasonOf, type Reason } from "@/lib/managers.reason.ts";
import type { RowCtl } from "@/lib/managers.row.use.ts";
import { managerSentence, sentenceMore, unsaidReason } from "@/lib/managers.sentence.ts";
import type { UnifiedRow } from "@/lib/managers.unified.ts";
import { useNow } from "@/lib/now.ts";
import { usePrivacy } from "@/lib/privacy.ts";
import type { SelfWork } from "@/lib/selfwork.ts";
import { taskText } from "@/lib/workspace.team.ts";

export interface ManagerListProps {
  rows: readonly UnifiedRow[];
  /** Accessible name of the table. */
  caption: string;
  canWrite: boolean;
  ctl: RowCtl;
  ask: Ask;
  health: Record<string, HealthItem>;
  selfWork: Record<string, SelfWork>;
  /** Session a Continue in dashboard runs for. */
  busyId: string | null;
  onContinue: (o: OtherRow, opts?: ContinueOpts) => void;
  /** Divisions, for faces, colours and rosters; empty until loaded. */
  teams?: readonly DivisionView[];
  /** Live workers per host manager id, for the face stack; a row without falls back to the count. */
  workersOf?: Record<string, readonly WorkerView[] | undefined>;
  /** Opens the peek panel; without it a row click opens the manager's page. */
  onPeek?: (r: UnifiedRow) => void;
}

const LIVE: readonly WorkerView["status"][] = ["running", "stopping", "paused"];
/** Workers of a row that still run. */
export const liveWorkers = (list: readonly WorkerView[] | undefined): WorkerView[] => (list ?? []).filter((w) => LIVE.includes(w.status));

/** Faces of the workers running for a row (each with its activity), the count when only that is known, "—" when none. */
export function WorkersCell({ r, workers }: { r: UnifiedRow; workers?: readonly WorkerView[] }) {
  const live = liveWorkers(workers as WorkerView[] | undefined);
  const { helpersUnchecked } = useSeen(r);
  if (helpersUnchecked && !live.length) return <span className="text-muted-foreground">{notChecked()}</span>;
  if (live.length) return <FaceStack bots={live.map((w) => ({ name: w.type, presence: w.status === "running" ? "working" as const : "waiting" as const, act: w.status === "paused" ? "paused" as const : undefined }))} label={LIST_SAY().workingFor(r.name)} size={24} />;
  return <span className="text-muted-foreground">{r.workers ? r.workersText : "—"}</span>;
}

const LINK = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring rounded-sm";
const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

const LEVEL_TEXT = { good: "", warn: TONE_CLASSES.warning.text, bad: TONE_CLASSES.danger.text, unknown: "text-muted-foreground" } as const;

/** In place of the sentence of a running row that was not read on this visit yet. */
const UncheckedLine = () => (
  <span className="flex min-w-0 items-start gap-1.5">
    <UNCHECKED_ICON aria-hidden className={cn("mt-[3px] size-3.5 shrink-0", TONE_CLASSES.neutral.text)} />
    <span className="text-sm text-muted-foreground">{notChecked()}</span>
  </span>
);

/**
 * The row's sentence behind its activity picture (the status label is the picture's name), Answer while it waits, and under it a
 * health or self-work line with its button, or what the sentence leaves unsaid. `clamp`: two lines, all of it on hover.
 */
function Happening({ r, p, now, hidePaths, clamp }: { r: UnifiedRow; p: ManagerListProps; now: number; hidePaths: boolean | undefined; clamp?: boolean }) {
  const { stale, unchecked } = useSeen(r);
  if (unchecked) return <UncheckedLine />;
  const m = r.m;
  const s = managerSentence(r, now, hidePaths);
  const text = (m ? p.ctl.pending[m.id] : undefined) ?? s.text;
  const reason = m ? reasonOf(r.status, p.health[m.id], p.selfWork[m.id]) : null;
  const own = !reason || reason.text === r.status.reason;
  const unsaid = unsaidReason(r, s.rule);
  const under: Reason | null = !own ? { ...reason, text: taskText(reason.text, hidePaths) }
    : unsaid || reason?.action ? { tone: r.status.tone === "warning" ? "warning" : "muted", ...reason, text: taskText(unsaid, hidePaths) } : null;
  const more = sentenceMore(r, s.rule);
  const line = <span title={clamp ? text : undefined} className={cn("text-sm [overflow-wrap:anywhere]",LEVEL_TEXT[s.level], clamp && "line-clamp-2")}>{text}</span>;
  return (
    <span className="flex min-w-0 items-start gap-1.5">
      <span role="img" aria-label={r.status.label} className="mt-0.5 inline-flex shrink-0"><StatusMark status={r.status} size={14} className={TONE_CLASSES[r.status.tone].text} /></span>
      <span className="flex min-w-0 flex-col items-start gap-0.5">
        {clamp ? <Tooltip content={more ? `${text} · ${more}` : text} focusable>{line}</Tooltip> : line}
        {s.rule === "waits" && m && p.canWrite && <a href={hashHref(r.href)} onClick={stop} className={cn(buttonVariants({ size: "xs", variant: "outline" }), "max-sm:min-h-11")}>{SENTENCE_SAY().answerButton}</a>}
        <ReasonLine r={under} clamp={clamp} canWrite={p.canWrite} busy={stale || (!!m && p.ctl.busyId === m.id)} onAction={(a) => m && p.ctl.health(m, a)} />
      </span>
    </span>
  );
}

/** The ⋯ menu: host rows get the full host menu (Open, Resume, Stop, …), terminal rows Open, Continue and copy commands. Read-only: none. Locked until the list is read on this visit; the row itself still opens. */
function Menu({ r, p, className }: { r: UnifiedRow; p: ManagerListProps; className?: string }) {
  const { stale } = useSeen(r);
  if (!p.canWrite) return null;
  return (
    <fieldset disabled={stale} className="contents">
      {r.m ? <RowMenu m={r.m} status={r.status} warn={p.health[r.m.id]} workers={r.workers ?? 0} ctl={p.ctl} ask={p.ask} className={className} />
        : r.o && <TerminalMenu o={r.o} name={r.name} busy={p.busyId === r.o.sessionId} onContinue={p.onContinue} className={className} />}
    </fieldset>
  );
}

/** Hover and focus actions: peek, and Open chat for a dashboard manager. */
function Quick({ r, p }: { r: UnifiedRow; p: ManagerListProps }) {
  const t = LIST_SAY();
  return (
    <span className="flex items-center justify-end gap-0.5 opacity-100 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100">
      {r.m && <a href={hashHref(r.href)} aria-label={t.openChatWith(r.name)} title={t.openChat} className={cn(buttonVariants({ size: "icon-sm", variant: "ghost" }), "max-sm:size-11")}><MessageSquare aria-hidden /></a>}
      {p.onPeek && <Button size="icon-sm" variant="ghost" data-peek aria-label={t.peekAt(r.name)} title={t.peek} className="max-sm:size-11" onClick={() => p.onPeek!(r)}><PanelRightOpen aria-hidden /></Button>}
    </span>
  );
}

interface RowProps { r: UnifiedRow; p: ManagerListProps; now: number; hidePaths: boolean | undefined }

function Row({ r, p, now, hidePaths, divisions }: RowProps & { divisions: boolean }) {
  const href = hashHref(r.href);
  const team = teamOf(r.agent, p.teams);
  return (
    <TableRow className="group cursor-pointer" onClick={() => (p.onPeek ? p.onPeek(r) : (location.hash = href))}>
      {/* The widths keep all columns inside a 1280 px window (about 960 px for the table): long text wraps. */}
      <TableCell className="px-1.5 whitespace-normal"><a href={href} onClick={stop} className={`block w-max max-w-44 min-w-0 [&_.truncate]:break-words [&_.truncate]:whitespace-normal ${LINK}`}><ManagerCell r={useSeen(r).r} teams={p.teams ?? []} /></a><div onClick={stop} className="mt-1 xl:hidden"><SourceBadge source={r.source} /></div></TableCell>
      {divisions && <TableCell className="px-1.5"><div className="max-w-28" title={r.division ?? undefined}><TeamChip name={r.division} team={team} /></div></TableCell>}
      <TableCell onClick={stop} className="cursor-default px-1.5 whitespace-normal"><div className="w-max max-w-64 min-w-0"><Happening r={r} p={p} now={now} hidePaths={hidePaths} clamp /></div></TableCell>
      <TableCell className="px-1.5 tabular-nums"><WorkersCell r={r} workers={r.m ? p.workersOf?.[r.m.id] : undefined} /></TableCell>
      <TableCell className="px-1.5 whitespace-normal tabular-nums"><span className="block w-max max-w-24">{costText(r.costUsd)}</span></TableCell>
      <TableCell className="px-1.5"><RelativeTime iso={r.lastActivity} /></TableCell>
      <TableCell onClick={stop} className="hidden cursor-default px-1.5 xl:table-cell"><SourceBadge source={r.source} /></TableCell>
      <TableCell onClick={stop} className="cursor-default px-1.5 text-right"><span className="flex items-center justify-end gap-0.5"><Quick r={r} p={p} /><Menu r={r} p={p} /></span></TableCell>
    </TableRow>
  );
}

function Card({ r, p, now, hidePaths }: RowProps) {
  return (
    <li className="flex items-start gap-1 rounded-lg bg-card p-3 text-card-foreground">
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <a href={hashHref(r.href)} className={`flex min-h-11 items-start justify-between gap-2 ${LINK}`}><ManagerCell r={useSeen(r).r} teams={p.teams ?? []} /></a>
        <Happening r={r} p={p} now={now} hidePaths={hidePaths} />
        <span className="flex flex-wrap items-center gap-1.5"><TeamChip name={r.division} team={teamOf(r.agent, p.teams)} /><SourceBadge source={r.source} /><WorkersCell r={r} workers={r.m ? p.workersOf?.[r.m.id] : undefined} /></span>
        <span className="text-xs text-muted-foreground tabular-nums">{costText(r.costUsd)} · <RelativeTime iso={r.lastActivity} /></span>
      </div>
      <span className="flex shrink-0 flex-col items-center">{p.onPeek && <Button size="icon-sm" variant="ghost" aria-label={LIST_SAY().peekAt(r.name)} className="size-11" onClick={() => p.onPeek!(r)}><PanelRightOpen aria-hidden /></Button>}<Menu r={r} p={p} /></span>
    </li>
  );
}

/** Desktop table (md+) and phone cards of the same rows; a row (or its name) opens the manager. */
export function ManagerList(p: ManagerListProps) {
  const t = LIST_SAY();
  const now = useNow();
  const hidePaths = usePrivacy();
  const divisions = p.rows.some((r) => r.division);
  return (
    <>
      <div className="hidden overflow-x-auto rounded-lg bg-card md:block">
        <Table aria-label={p.caption}>
          <TableHeader>
            <TableRow>
              <TableHead className="px-1.5">{t.manager}</TableHead>{divisions && <TableHead className="px-1.5">{t.division}</TableHead>}<TableHead className="px-1.5">{t.status}</TableHead><TableHead className="px-1.5">{t.helpers}</TableHead>
              <TableHead className="px-1.5">{t.cost}</TableHead><TableHead className="px-1.5 whitespace-normal">{t.lastActivity}</TableHead><TableHead className="hidden px-1.5 xl:table-cell">{t.source}</TableHead><TableHead className="px-1.5 text-right"><span className="sr-only">{t.actions}</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>{p.rows.map((r) => <Row key={r.key} r={r} p={p} now={now} hidePaths={hidePaths} divisions={divisions} />)}</TableBody>
        </Table>
      </div>
      <ul aria-label={p.caption} className="flex flex-col gap-2 md:hidden">{p.rows.map((r) => <Card key={r.key} r={r} p={p} now={now} hidePaths={hidePaths} />)}</ul>
    </>
  );
}
