import { useRef, useState } from "react";
import type { DivisionView } from "../../server/divisions.types.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import { ActFace, ActMark } from "@/components/act.mark.tsx";
import { Bot as BotIcon, CircleStop, Coins, Cpu, Inbox, ListTodo, Timer } from "lucide-react";
import { Mark } from "@/components/workspace.dock.marks.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { actOfTool, type Act } from "@/lib/act.ts";
import { LiveWorkers } from "@/components/manager.session.worker.list.tsx";
import { Truncate } from "@/components/ui/truncate.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { colorOf, divisionHref, iconOf } from "@/lib/divisions.view.ts";
import { purposeText } from "@/lib/divisions.purpose.ts";
import { divisionLabel } from "@/lib/workspace.manager.mark.ts";
import { fmtInt, fmtModel, fmtUsd, plural } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { fmtSpan } from "@/lib/workspace.turn.ts";
import { cardOf } from "@/lib/workspace.workers.ts";
import { inKeyOrder, useStill } from "@/lib/workspace.still.ts";
import { stripTaskId } from "@/lib/task.title.ts";
import { taskText, workingFirst, type Bot, type BotState } from "@/lib/workspace.team.ts";

const SAY = words(
  {
    idle: "Idle", working: "Working", paused: "Paused", done: "Done", stopped: "Stopped", failed: "Failed",
    liveLabel: (who: string) => `${who}, working. Open its live view`, actions: (who: string, state: string) => `${who}, ${state}. Actions`,
    last: (task: string) => `Last: ${task}`, noSpend: "no spend yet", page: "Open bot page", recent: "Recent work in this chat", lastRun: "Open its last run",
    team: (name: string) => `${name} team`, bots: (n: number) => plural(n, "bot"), busy: (n: number) => (n ? `${n} working now` : "all quiet"),
    noBots: "This team has no bots yet. Add some on the Divisions page.", list: "Bots", helpers: (n: number) => `Helpers in this chat (${n})`,
    unchecked: "Not checked yet", failedCheck: "Couldn't check",
  },
  {
    idle: "Menganggur", working: "Bekerja", paused: "Dijeda", done: "Selesai", stopped: "Dihentikan", failed: "Gagal",
    liveLabel: (who) => `${who}, sedang bekerja. Buka tampilan langsungnya`, actions: (who, state) => `${who}, ${state}. Tindakan`,
    last: (task) => `Terakhir: ${task}`, noSpend: "belum ada biaya", page: "Buka halaman bot", recent: "Pekerjaan terakhir di chat ini", lastRun: "Buka hasil terakhirnya",
    team: (name) => `Tim ${name}`, bots: (n) => `${fmtInt(n)} bot`, busy: (n) => (n ? `${fmtInt(n)} sedang bekerja` : "semua tenang"),
    noBots: "Tim ini belum punya bot. Tambahkan di halaman Divisions.", list: "List bot", helpers: (n) => `Helper di chat ini (${fmtInt(n)})`,
    unchecked: "Belum dicek", failedCheck: "Tidak bisa memeriksa",
  },
);
/** Said instead of who works or who is free while that was not read: not answered yet, or the read failed. */
export const notChecked = (failed?: boolean): string => (failed ? SAY().failedCheck : SAY().unchecked);
/** Tone and plain word of each bot state; colour is never the only cue. The word is in the language of the page when it is read. */
/** The two palest fills vanish on the grey team block in the light theme: there they take a stronger one. */
const ON_BLOCK: Partial<Record<ToneKey, string>> = {
  info: "bg-tone-info-border/60 dark:bg-tone-info-bg",
  neutral: "bg-tone-neutral-border/60 dark:bg-tone-neutral-bg",
};

export const STATE_TONE:Record<BotState, { tone: ToneKey; label: string }> = {
  idle: { tone: "neutral", get label() { return SAY().idle; } }, working: { tone: "info", get label() { return SAY().working; } },
  paused: { tone: "warning", get label() { return SAY().paused; } }, done: { tone: "success", get label() { return SAY().done; } },
  stopped: { tone: "neutral", get label() { return SAY().stopped; } }, failed: { tone: "danger", get label() { return SAY().failed; } },
};
/** A bot's face with the badge of what it does; `working` without a known step is thinking. */
export function Face({ role, size, working, act, className }: { role: string; size: number; working?: boolean; act?: Act; className?: string }) {
  return (
    <ActFace act={act ?? (working ? "think" : undefined)} size={size} className={className}>
      <AgentAvatar role={role} size={size} decorative />
    </ActFace>
  );
}

/** "2m 05s" since an ISO time, ticking each second. */
export function Elapsed({ since }: { since: string }) {
  const now = useNow(SECOND_TICK_MS);
  return <span className="tabular-nums">{fmtSpan(now - Date.parse(since))}</span>;
}

/** Where a team row's actions go: a worker's live panel, and its card in the chat (by Agent call id). */
interface RowActions { onOpenWorker?: (taskId: string) => void; onJump?: (toolUseId: string) => void; workers?: readonly WorkerView[] | null }

const MENU_ITEM = `flex min-h-8 items-center rounded-md px-2 text-xs hover:bg-accent max-sm:min-h-11 ${FOCUS}`;

/** A stopped bot has no activity of its own: its badge draws the stop sign. */
const STATE_ACT: Record<Exclude<BotState, "stopped">, Act> = { idle: "idle", working: "think", paused: "paused", done: "done", failed: "failed" };

function BotRow({ bot: b, hidePaths, act }: { bot: Bot; hidePaths?: boolean; act: RowActions }) {
  const [menu, setMenu] = useState(false);
  const s = STATE_TONE[b.state];
  const label = b.nickname && b.nickname !== b.name ? `${b.nickname} (${b.name})` : b.name;
  const task = b.worker?.description && taskText(stripTaskId(b.worker.description), hidePaths);
  const w = b.worker;
  // A nested worker has no card of its own: its top-level ancestor's card stands in.
  const card = w?.toolUseId ? cardOf(w.toolUseId, act.workers ?? null) : undefined;
  const open = b.state === "working" && w && act.onOpenWorker ? () => act.onOpenWorker!(w.taskId) : () => setMenu((x) => !x);
  return (
    <li className="flex min-w-0 flex-col">
      <button type="button" onClick={open} aria-expanded={b.state === "working" ? undefined : menu} aria-label={b.state === "working" ? SAY().liveLabel(label) : SAY().actions(label, s.label)}
        className={`flex min-w-0 items-start gap-3 px-3 py-2.5 text-left hover:bg-accent/60 ${FOCUS}`}>
        <Face role={b.name} size={32} act={b.state === "working" ? actOfTool(w?.lastTool) : undefined} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-2">
            <Truncate className="text-sm font-medium">{label}</Truncate>
            <ToneBadge tone={s.tone} className={`ml-auto shrink-0 ${ON_BLOCK[s.tone] ?? ""}`}
              lead={b.state === "stopped" ? <CircleStop aria-hidden className="size-3 shrink-0" /> : <ActMark act={STATE_ACT[b.state]} size={12} still={b.state !== "working"} className="text-current" />}>{s.label}</ToneBadge>
          </span>
          {b.job && <span className="flex min-w-0 items-center text-xs text-muted-foreground"><Mark icon={Timer} /><Truncate>{b.job}</Truncate></span>}
          {b.state === "working" && task && <span className="text-xs break-words"><Mark icon={ListTodo} />{task} · <Elapsed since={b.worker!.startedAt} /></span>}
          {b.state !== "working" && b.state !== "idle" && task && <span className="flex min-w-0 items-baseline gap-1 text-xs text-muted-foreground"><span className="line-clamp-1 min-w-0"><Mark icon={ListTodo} />{SAY().last(task)}</span>{w?.endedAt && <span className="shrink-0">· <RelativeTime iso={w.endedAt} /></span>}</span>}
          <span className="text-xs text-muted-foreground tabular-nums"><Mark icon={Cpu} />{fmtModel(b.model)} · <Mark icon={Coins} />{b.spendUsd === undefined ? SAY().noSpend : fmtUsd(b.spendUsd)}</span>
        </div>
      </button>
      {menu && (
        <div className="flex flex-col gap-0.5 px-3 pb-2 pl-14">
          <a href={`#/agents/${encodeURIComponent(b.name)}`} className={MENU_ITEM}>{SAY().page}</a>
          {card && act.onJump && <button type="button" onClick={() => act.onJump!(card)} className={MENU_ITEM}>{SAY().recent}</button>}
          {w && act.onOpenWorker && <button type="button" onClick={() => act.onOpenWorker!(w.taskId)} className={MENU_ITEM}>{SAY().lastRun}</button>}
        </div>
      )}
    </li>
  );
}

export interface TeamProps {
  team: DivisionView;
  bots: Bot[];
  managerId: string;
  workers: WorkerView[] | null;
  /** The read of the chat, helpers included, failed. */
  readFailed?: boolean;
  readOnly: boolean;
  onWorkers?: (list: WorkerView[]) => void;
  /** Privacy mode (undefined until known): task lines show paths by their last part only. */
  hidePaths?: boolean;
  onOpenWorker?: (taskId: string) => void;
  onJump?: (toolUseId: string) => void;
  /** Replaces the default 420 px popover width (the dock gives it the card's width). */
  className?: string;
  /** In a dock card: the bots show this many a page, the helpers `HELPERS_PAGE`. Without it, all of them. */
  pageSize?: number;
}

/** Helpers a page in a card: a helper row is about 200 px tall at 250 px wide, so five would be taller than a screen. */
const HELPERS_PAGE = 3;

/** Who is on the team and what each bot is doing; Stop, Pause and Resume come from the Managers page's own worker list. */
export function TeamView({ team, bots, managerId, workers, readFailed, readOnly, onWorkers, hidePaths, onOpenWorker, onJump, className = "w-[min(420px,calc(100vw-1rem))]", pageSize }: TeamProps) {
  const Icon = iconOf(team);
  const sorted = workingFirst(bots);
  // In pages a bot that starts or stops waits while he is here: the one he reads never leaves the page.
  const box = useRef<HTMLElement>(null);
  const keys = useStill(sorted.map((b) => b.name), () => (pageSize ? box.current : null));
  const paged = usePager(inKeyOrder(sorted, keys, (b) => b.name), pageSize ?? Math.max(1, bots.length));
  const busy = bots.filter((b) => b.state === "working").length;
  const t = SAY();
  return (
    <section ref={box} aria-label={t.team(divisionLabel(team.name))} className={cn("flex flex-col", className)}>
      <header className="flex items-start gap-3 p-3">
        <span aria-hidden className={cn("flex size-10 flex-none items-center justify-center rounded-xl", colorOf(team))}><Icon className="size-5" /></span>
        <div className="flex min-w-0 flex-col gap-0.5">
          <h2 className="text-sm font-semibold"><a href={divisionHref(team.id)} className={`inline-flex rounded-sm underline-offset-2 hover:underline max-sm:min-h-11 max-sm:items-center ${FOCUS}`}>{divisionLabel(team.name)}</a></h2>
          {team.purpose && <p className="line-clamp-2 text-xs text-muted-foreground">{purposeText(team)}</p>}
          <p className="text-xs text-muted-foreground">{t.bots(bots.length)} · {workers === null ? notChecked(readFailed) : t.busy(busy)}</p>
        </div>
      </header>
      {bots.length === 0 ? <p className="p-3 text-sm text-muted-foreground"><Mark icon={Inbox} className="size-3.5" />{t.noBots}</p>
        : <ul aria-label={t.list} className="flex flex-col gap-1">{paged.visible.map((b) => <BotRow key={b.name} bot={b} hidePaths={hidePaths} act={{ onOpenWorker, onJump, workers }} />)}</ul>}
      <Pager {...paged.pager} label={t.list} className="px-3 py-1" />
      {workers && workers.length > 0 && (
        <details>
          <summary className={`flex min-h-10 cursor-pointer items-center px-3 text-sm font-medium max-sm:min-h-11 ${FOCUS}`}><Mark icon={BotIcon} className="size-3.5" />{t.helpers(workers.length)}</summary>
          <LiveWorkers managerId={managerId} workers={workers} readOnly={readOnly} onWorkers={onWorkers} pageSize={pageSize && HELPERS_PAGE} />
        </details>
      )}
    </section>
  );
}

/** Text colour of the memory left: a plain number, never a warning; muted when unknown. */
export const leftTone = (left: number | null) => (left === null ? "text-muted-foreground" : "text-foreground");
