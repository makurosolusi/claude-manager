// The machine beside the chat: how busy it is, why only so many helpers run, what makes it slow (docs/plans/machine-card-t2783.md).
import { ArrowRight } from "lucide-react";
import type { MachineHistory, MachineNow } from "../../server/machine.types.ts";
import { MachineSpark } from "@/components/machine.spark.tsx";
import { SkeletonBar } from "@/components/ui/skeleton.tsx";
import { StaleNote, type CardView } from "@/components/workspace.dock.cards.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { getJson } from "@/lib/api.client.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { ageText, CARD_SAY, cardGauges, foldedFact, heldLine, helperReason, slowLines, whoName } from "@/lib/machine.card.ts";
import { clockText, HEAD_SAY } from "@/lib/machine.head.words.ts";
import { historyLine, type Gauge, type Level, type Line } from "@/lib/machine.judge.ts";
import { fmtBytes, SYSTEM_POLL_MS } from "@/lib/machine.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { useDockRead, type DockRead } from "@/lib/workspace.dock.read.ts";

const HISTORY_POLL_MS = 5 * 60_000;

/** Good is plain, so only trouble has a colour. */
const LEVEL_TONE: Record<Level, string> = { good: "text-foreground", warn: TONE_CLASSES.warning.text, bad: TONE_CLASSES.danger.text, unknown: "text-muted-foreground" };
/** A number that is not from now raises no alarm. */
const OLD = "text-muted-foreground";

function Meter({ label, figure, pct, gauge, detail, full, old }: { label: string; figure: string; pct: number | null; gauge: Gauge; detail: string; full?: string; old: boolean }) {
  const tone = old ? OLD : LEVEL_TONE[gauge.level];
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="flex flex-wrap items-baseline gap-x-2">
        <span className={cn("text-2xl font-semibold tabular-nums", tone)}>{figure}</span>
        {pct !== null && <span className={cn("text-xs font-medium", tone)}>{gauge.word}</span>}
      </p>
      {pct !== null && (
        <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="h-1.5 overflow-hidden rounded-full bg-muted">
          <div style={{ width: `${pct}%` }} className={cn("h-full rounded-full bg-current motion-safe:transition-[width] motion-safe:duration-500", tone)} />
        </div>
      )}
      <p className="text-xs text-muted-foreground tabular-nums" title={full}>{detail}</p>
    </div>
  );
}

function Numbers({ view, old, okAt }: { view: MachineNow; old: boolean; okAt: number | null }) {
  const now = useNow(SECOND_TICK_MS);
  const t = CARD_SAY();
  const { system, helpers, top } = view;
  const g = cardGauges(system);
  const held = heldLine(view);
  // One name per entry, cut with an ellipsis, so that a long one never widens the column.
  const most = top?.cpu ?? [];
  return (
    <>
      <div className="grid grid-cols-2 gap-x-3">
        <Meter label={t.processor} figure={g.cpuText} pct={system.cpuPct == null ? null : g.cpu.pct} gauge={g.cpu} detail={t.cores(system.cpus)} old={old} />
        <Meter label={t.memory} figure={g.memoryText} pct={g.memory.pct} gauge={g.memory} detail={g.memory.pct === null ? g.memory.figure : t.free(fmtBytes(system.mem.availableBytes!))} full={g.memory.figure} old={old} />
      </div>
      <div className="flex flex-col gap-0.5">
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span className="text-xs text-muted-foreground">{t.helper}</span>
          <span className="tabular-nums">{t.running(helpers.here, helpers.fit)}{helpers.elsewhere > 0 && ` · ${t.elsewhere(helpers.elsewhere)}`}</span>
        </p>
        <p className="text-xs text-muted-foreground">{helperReason(view)}</p>
        {held && <p className="text-xs text-muted-foreground tabular-nums">{held}</p>}
      </div>
      <div className="flex flex-col gap-0.5 text-xs">
        {!old && slowLines(view).map((l) => <p key={l.text} className={l.level === "good" ? undefined : LEVEL_TONE[l.level]}>{l.text}</p>)}
        {most.length > 0 && (
          <p className="flex min-w-0 flex-wrap gap-x-1 text-muted-foreground tabular-nums">
            <span>{t.most}:</span>
            {most.map((m, i) => (
              <span key={whoName(m.who)} className="flex max-w-full min-w-0 gap-x-1">
                <span className="truncate" title={whoName(m.who)}>{whoName(m.who)}</span>
                <span className="shrink-0">{m.pct}%{i < most.length - 1 && " ·"}</span>
              </span>
            ))}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-3 text-xs text-muted-foreground tabular-nums max-sm:-my-2">
        <span>{okAt !== null && ageText(okAt, now)}</span>
        <a href="#/machine" className={cn("inline-flex min-h-7 shrink-0 items-center gap-1 rounded hover:underline max-sm:min-h-11", FOCUS)}>
          {t.page}<ArrowRight aria-hidden className="size-3" />
        </a>
      </div>
    </>
  );
}

function MachineBody({ read }: { read: DockRead<MachineNow> }) {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <StaleNote what={CARD_SAY().what} facts={read} onRetry={() => void read.reload()} />
      {read.data ? <Numbers view={read.data} old={!!read.fail} okAt={read.okAt} /> : !read.fail && <SkeletonBar className="h-3.5 w-2/3" />}
    </div>
  );
}

/** Held under the chat's id, so a switch of chat never shows the other one's helpers. `on` false reads nothing. */
function useMachineRead(on: boolean, chat: string | undefined): DockRead<MachineNow> {
  return useDockRead(() => getJson<MachineNow>("/api/machine/now", chat ? { chat } : {}), { on, ms: SYSTEM_POLL_MS, name: "card:machine", key: chat ?? "" });
}

/** `machine`: a block that is watched and never absent. */
export function useMachineCard(on: boolean, chat: string | undefined): CardView {
  const read = useMachineRead(on, chat);
  const loading = on && !read.data && !read.fail;
  const folded = read.data && foldedFact(read.data.system);
  return {
    facts: { content: !!read.data, still: true, loading, unread: loading, fail: read.fail, okAt: read.okAt },
    meta: folded?.text,
    metaTitle: folded?.full,
    // An old number raises no alarm.
    warn: !read.fail && !!folded?.hot,
    body: <MachineBody read={read} />,
  };
}

/** One 24 h line with its worst moment in words. Processor load can pass 100%, which a lay reader takes for a mistake. */
function Day({ id, line }: { id: "memory" | "cpu"; line: Line }) {
  const t = HEAD_SAY();
  const share = (pct: number) => Math.min(100, Math.round(pct));
  // The processor is called what the meter above calls it.
  const label = id === "cpu" ? CARD_SAY().processor : t.label[id];
  return (
    <div className="min-w-0">
      <p className="text-xs text-muted-foreground">{label}</p>
      <MachineSpark line={line} label={t.lineLabel(label)} level={(pct) => Math.min(100, pct) / 100}
        summary={(id === "memory" ? t.fullest : t.busiest)(clockText(line.fullest.at), `${share(line.fullest.value)}%`)}
        text={(when, pct) => t.at(when, `${share(pct)}%`)} />
    </div>
  );
}

/** The same card in the large layer, with the day behind it. */
export function MachinePanel({ chat }: { chat?: string }) {
  const read = useMachineRead(true, chat);
  const history = useDockRead(() => getJson<MachineHistory>("/api/machine/history"), { on: true, ms: HISTORY_POLL_MS, name: "card:machine.history" });
  const now = useNow(SECOND_TICK_MS);
  const lines = historyLine(history.data?.points ?? [], now);
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <MachineBody read={read} />
      <StaleNote what={CARD_SAY().history} facts={history} onRetry={() => void history.reload()} />
      {lines.cpu && <Day id="cpu" line={lines.cpu} />}
      {lines.memory && <Day id="memory" line={lines.memory} />}
    </div>
  );
}
