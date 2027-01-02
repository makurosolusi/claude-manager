import type { ReactNode } from "react";
import type { Topic } from "../../board/board.types.ts";
import type { ShellInfo } from "../../host/shells.types.ts";
import { TopicTag, topicOfRun } from "@/components/topic.tag.tsx";
import type { NowHints } from "../../since/since.types.ts";
import { divisionHref } from "@/lib/divisions.view.ts";
import { Pager, usePager } from "@/components/pager.tsx";
import { SHOW_MORE_PANEL, SHOW_MORE_WIDGET, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { ShellChip } from "@/components/shell.chip.tsx";
import { STACK_GAP } from "@/components/face.stack.tsx";
import { EndedShellRow } from "@/components/shell.ended.tsx";
import { SpeakerFace } from "@/components/workspace.speaker.tsx";
import { WorkerChip } from "@/components/workspace.activity.tsx";
import { cardCount, NothingNow, type CardView } from "@/components/workspace.dock.cards.tsx";
import { Elsewhere, type ElsewhereRow } from "@/components/workspace.dock.elsewhere.tsx";
import { TeamFaces } from "@/components/workspace.dock.team.tsx";
import { Mark, uncheckedIcon } from "@/components/workspace.dock.marks.tsx";
import { Timer, TriangleAlert } from "lucide-react";
import { FOCUS } from "@/components/workspace.header.tsx";
import { Face, notChecked, type TeamProps } from "@/components/workspace.team.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { plainTaskTitle } from "@/lib/worker.title.ts";
import type { ShellRun } from "@/lib/workspace.background.ts";
import { clashLine, slowLine } from "@/lib/workspace.now.hints.ts";
import { botLabel, speakerName, type Speaker } from "@/lib/workspace.persona.ts";
import { taskText } from "@/lib/workspace.team.ts";
import type { ActiveBot, Mood } from "@/lib/workspace.turn.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    waits: "waits for you", waitsCount: (n: number) => (n === 1 ? "waits for you" : "wait for you"), working: "working", nobody: "Nobody",
    doing: (name: string, step: string) => `${name} is ${step}`, waitsName: "Waits for you", workingDot: "Working", list: "Working now", nobodyNow: "Nobody is working right now.",
    team: "Whole team", count: "working",
  },
  {
    waits: "menunggu Anda", waitsCount: () => "menunggu Anda", working: "bekerja", nobody: "Tidak ada",
    doing: (name, step) => `${name}: ${step}`, waitsName: "Menunggu Anda", workingDot: "Bekerja", list: "Sedang berjalan", nobodyNow: "Saat ini tidak ada yang bekerja.",
    team: "Seluruh tim", count: "bekerja",
  },
);

/** What the Working now card shows. */
export interface RunData {
  speaker: Speaker; live: boolean; mood: Mood; label: string; bots: ActiveBot[];
  /** A question or an approval of this chat waits for the owner. */ waiting?: boolean;
  /** The chat's helpers were not read yet, so "nobody" cannot be said. */ unread?: boolean;
  /** Their read failed, rather than still being out. */ readFailed?: boolean;
  shells: readonly ShellRun[]; shellInfos: readonly ShellInfo[];
  /** Commands the host found finished without an end event, and what Dismiss needs. */
  ended?: readonly ShellInfo[]; managerId?: string; readOnly?: boolean;
  onOpenShell?: (taskId: string) => void; onOpenWorker?: (taskId: string) => void;
  /** Helpers on one file, and those that take long for their role. */ hints?: NowHints | null;
  /** The requests, to say which one each helper works on. */ topics?: readonly Topic[];
}

/** A helper that stopped and goes on only when the owner says so. */
interface WaitingBot { taskId: string; toolUseId?: string; name: string; label: string; task: string }

/** The paused workers of the team: each waits for the owner, as the strip above the chat says too. */
export const waitingBots = (team: Pick<TeamProps, "workers" | "hidePaths"> | undefined): WaitingBot[] =>
  (team?.workers ?? []).filter((w) => w.status === "paused").map((w) => ({ taskId: w.taskId, toolUseId: w.toolUseId, name: w.type, label: botLabel(w.type), task: plainTaskTitle(taskText(w.description, team?.hidePaths)) }));

/** The manager's own row: it waits for the owner, or it works by itself (a team or a command at work has rows of its own). */
const managerRow = (r: RunData) => !!r.waiting || (r.live && r.mood !== "waiting");
const step = (label: string) => label.replace(/…$/, "").replace(/^./, (c) => c.toLowerCase());

/** Who and what the card counts, and whether anything runs or waits at all. */
export function nowFacts(r: RunData, waits: readonly WaitingBot[]) {
  const working = r.bots.length + r.shells.length + (r.live && managerRow(r) && !r.waiting ? 1 : 0);
  const waiting = waits.length + (r.waiting ? 1 : 0);
  return { working, waiting, content: working + waiting > 0 };
}

/** The closed card in one line, who works first (the number beside the title): "2 working · 1 waits for you". */
export const nowMeta = (n: { working: number; waiting: number }, unread = false, failed = false): string =>
  [n.working ? `${n.working} ${SAY().working}` : "", n.waiting ? `${n.waiting} ${SAY().waitsCount(n.waiting)}` : ""].filter(Boolean).join(" · ") || (unread ? notChecked(failed) : SAY().nobody);

function WaitingRow({ bot: b, topic, hidePaths, onOpen }: { bot: WaitingBot; topic?: Topic; hidePaths?: boolean; onOpen?: (taskId: string) => void }) {
  const body = (
    <>
      <Face role={b.name} size={22} act="you" />
      <span className="flex min-w-0 flex-1 flex-col text-left">
        <span className="truncate font-medium">{b.label}</span>
        {topic && <TopicTag topic={topic} hidePaths={hidePaths} className="text-xs" />}
        <span className="line-clamp-2 text-xs break-words"><span className={TONE_CLASSES.warning.text}>{SAY().waits}</span>{b.task && <span className="text-muted-foreground"> · {b.task}</span>}</span>
      </span>
    </>
  );
  const box = "flex min-h-8 w-full min-w-0 items-center gap-2 rounded-md bg-tone-warning-bg py-1 pr-2 pl-1.5 text-sm max-sm:min-h-11";
  return onOpen ? <button type="button" onClick={() => onOpen(b.taskId)} className={cn(box, "hover:bg-tone-warning-bg/70", FOCUS)}>{body}</button> : <div className={box}>{body}</div>;
}

type NowRow = { waits: WaitingBot } | { bot: ActiveBot } | { shell: ShellRun } | { ended: ShellInfo };

/** Who works on what and for how long: first what waits for the owner, then the helpers, then background commands (the card 5 rows a page); each opens its live view. */
export function NowBody({ run: r, team, panel = false }: { run: RunData; team?: TeamProps; panel?: boolean }) {
  const waits = waitingBots(team);
  const rows: NowRow[] = [
    ...waits.map((w) => ({ waits: w })), ...r.bots.map((bot) => ({ bot })), ...r.shells.map((shell) => ({ shell })),
    ...(r.managerId ? (r.ended ?? []).map((ended) => ({ ended })) : []),
  ];
  const grown = useShowMore(rows, { initial: SHOW_MORE_PANEL });
  const paged = usePager(rows, SHOW_MORE_WIDGET);
  const visible = panel ? grown.visible : paged.visible;
  const clash = r.hints ? clashLine(r.hints.clashes, r.bots) : null;
  const slow = new Map(r.hints?.slow.map((s) => [s.taskId, slowLine(s)]));
  const t = SAY();
  return (
    <>
      {clash && <p role="status" className={cn("text-xs [overflow-wrap:anywhere]", TONE_CLASSES.warning.text)}><Mark icon={TriangleAlert} />{clash}</p>}
      {/* px-1: the face's badge is drawn outside its box and must not spill past the card's edge. */}
      {managerRow(r) && (
        <p className="flex min-w-0 items-center gap-2 px-1 py-0.5 text-sm">
          <SpeakerFace speaker={r.speaker} size={22} mood={r.waiting ? undefined : r.mood} act={r.waiting ? "you" : undefined} />
          <span className="min-w-0 flex-1 break-words">{r.waiting ? <>{speakerName(r.speaker)} <span className={TONE_CLASSES.warning.text}>{t.waits}</span></> : t.doing(speakerName(r.speaker), step(r.label))}</span>
          <span className="sr-only">{r.waiting ? t.waitsName : t.workingDot}</span>
        </p>
      )}
      {visible.length > 0 && (
        <ul aria-label={t.list} className="flex flex-col gap-2">
          {visible.map((v) => ("waits" in v ? <li key={v.waits.taskId} className="min-w-0"><WaitingRow bot={v.waits} topic={topicOfRun(r.topics, v.waits.toolUseId, v.waits.taskId)} hidePaths={team?.hidePaths} onOpen={r.onOpenWorker} /></li>
            : "bot" in v ? <li key={v.bot.taskId} className="min-w-0"><WorkerChip bot={v.bot} topic={topicOfRun(r.topics, v.bot.toolUseId, v.bot.taskId)} hidePaths={team?.hidePaths} onOpenWorker={r.onOpenWorker} layout="row" />{slow.has(v.bot.taskId) && <p className="pt-0.5 pl-9 text-xs text-muted-foreground"><Mark icon={Timer} />{slow.get(v.bot.taskId)}</p>}</li>
            : "shell" in v ? <li key={v.shell.taskId}><ShellChip shell={v.shell} info={r.shellInfos.find((i) => i.taskId === v.shell.taskId)} onOpen={r.onOpenShell} layout="row" /></li>
            : <li key={v.ended.taskId}><EndedShellRow info={v.ended} managerId={r.managerId!} readOnly={r.readOnly === true} onOpen={r.onOpenShell} /></li>))}
        </ul>
      )}
      {/* In the card the team's line below says that it was not checked itself. */}
      {rows.length === 0 && !managerRow(r) && (panel || !team?.bots.length || team.workers !== null) && <NothingNow mark={r.unread || team?.workers === null ? <Mark icon={uncheckedIcon(r.readFailed)} /> : undefined}>{r.unread || team?.workers === null ? notChecked(r.readFailed) : t.nobodyNow}</NothingNow>}
      {!panel && <Pager {...paged.pager} label={t.list} />}
      <ShowMore left={panel ? grown.left : 0} onMore={grown.more} />
    </>
  );
}

/** Faces shown in the head, side by side and few enough for the 280 px column; the rest is "+2". */
const FACES_MAX = 2;

/** The faces of who works or waits, in the card's head. */
function Faces({ names }: { names: readonly string[] }) {
  if (!names.length) return null;
  return (
    <span aria-hidden className={cn("flex shrink-0 items-center", STACK_GAP)}>
      {names.slice(0, FACES_MAX).map((n, i) => <Face key={`${n}${i}`} role={n} size={18} />)}
      {names.length > FACES_MAX && <span className="text-xs text-muted-foreground">+{names.length - FACES_MAX}</span>}
    </span>
  );
}

/** The Working now card: what runs and who waits, `picture` under them, then the whole team, which is always there. `others` is one closed line in it; work there never brings the card up, somebody who waits for the owner there does. */
export function nowCard(run: RunData, team: TeamProps | undefined, others: readonly ElsewhereRow[] = [], picture?: ReactNode): CardView {
  const waits = waitingBots(team);
  const facts = nowFacts(run, waits);
  const waitsThere = others.filter((r) => r.waits).length;
  const n = { working: facts.working, waiting: facts.waiting + waitsThere };
  // The number counts who works; who waits is said in words.
  const count = cardCount(n.working, SAY().count, SAY().count);
  const busy = facts.content || waitsThere > 0;
  const unchecked = team?.bots.length && team.workers === null ? notChecked(team.readFailed) : "";
  return {
    facts: { content: busy || !!team?.bots.length, still: !busy, unread: run.unread },
    count,
    warn: n.waiting > 0,
    meta: [busy || !unchecked ? nowMeta(n, run.unread, run.readFailed) : "", unchecked].filter(Boolean).join(" · "),
    head: <Faces names={[...waits, ...run.bots].map((b) => b.name)} />,
    body: <>{(facts.content || !waitsThere) && <NowBody run={run} team={team} />}{picture}{team && <TeamFaces {...team} seeAll={{ href: divisionHref(team.team.id), label: SAY().team }} />}<Elsewhere rows={others} /></>,
  };
}
