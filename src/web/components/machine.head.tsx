// The head of the Machine page: is it fine, the one thing to press, three live gauges and what the app did by itself.
import { useState } from "react";
import { CircleCheck, CircleHelp, OctagonAlert, TriangleAlert, type LucideIcon } from "lucide-react";
import type { MachineHistory } from "../../server/machine.types.ts";
import { TAP } from "@/components/claude.ui.tsx";
import { MachineSpark } from "@/components/machine.spark.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Skeleton, SkeletonBar } from "@/components/ui/skeleton.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";
import { fmtFixed } from "@/lib/format.ts";
import { HEAD_SAY, clockText, whenText } from "@/lib/machine.head.words.ts";
import { gauges, hardest, historyLine, verdict, type Advice, type Gauge, type Level, type Line, type MachineFacts } from "@/lib/machine.judge.ts";
import { fmtBytes } from "@/lib/machine.ts";

const LEVEL: Record<Level, { tone: ToneKey; Icon: LucideIcon }> = {
  good: { tone: "success", Icon: CircleCheck }, warn: { tone: "warning", Icon: TriangleAlert },
  bad: { tone: "danger", Icon: OctagonAlert }, unknown: { tone: "neutral", Icon: CircleHelp },
};
/** A change in free disk space worth saying. */
const DISK_CHANGE_BYTES = 1024 ** 3;
const TOP = 3;

/** The words of a suggestion's button: Force quit once its app ignored the close. */
export const actionLabel = (a: Advice, ignored: ReadonlySet<string>, forceQuit: string): string => (a.app && ignored.has(a.app.asn) ? forceQuit : a.action);

export interface HeadProps {
  facts: MachineFacts; advice: readonly Advice[]; history: MachineHistory | null; now: number; readOnly: boolean; busy: boolean;
  /** False while a source of suggestions is still loading. */
  settled: boolean;
  /** The id of the suggestion being run, if any. */
  pending: string | null;
  ignored: ReadonlySet<string>; forceQuit: string;
  /** The system reading failed and there is none. */
  failed?: { error: string; retry: () => void };
  onRun: (a: Advice) => void;
  onJump: (section: "memory" | "disk") => void;
}

interface TileProps {
  gauge: Gauge; line: Line | null; diskTotal: number; change: number | null; expanded?: boolean; onPress: () => void;
}

function lineProps(id: Gauge["id"], line: Line, diskTotal: number) {
  const t = HEAD_SAY();
  if (id === "disk") {
    const total = diskTotal || Math.max(...line.points.map((p) => p.value ?? 0)) * 1.1 || 1;
    return {
      level: (free: number) => 1 - free / total,
      summary: t.fullest(clockText(line.fullest.at), t.free(fmtBytes(line.fullest.value))),
      text: (when: string, free: number) => t.at(when, t.free(fmtBytes(free))),
    };
  }
  const top = Math.max(100, line.fullest.value);
  const say = id === "memory" ? t.fullest : t.busiest;
  return {
    level: (pct: number) => pct / top,
    summary: say(clockText(line.fullest.at), `${Math.round(line.fullest.value)}%`),
    text: (when: string, pct: number) => t.at(when, `${Math.round(pct)}%`),
  };
}

function Tile({ gauge, line, diskTotal, change, expanded, onPress }: TileProps) {
  const t = HEAD_SAY();
  const { tone, Icon } = LEVEL[gauge.level];
  const label = t.label[gauge.id];
  return (
    <li data-gauge={gauge.id} className="flex min-w-0 flex-col gap-1 rounded-md border p-2 @xl:p-3">
      <button type="button" onClick={onPress} aria-expanded={expanded} className="flex min-h-11 min-w-0 cursor-pointer flex-col gap-1 rounded-md text-left focus-ring hover:bg-muted/50">
        <span className="text-xs text-muted-foreground">{label}</span>
        <span className={cn("flex min-w-0 items-center gap-1 text-sm font-semibold", TONE_CLASSES[tone].text)}>
          <Icon aria-hidden className="size-4 shrink-0" />
          <span className="min-w-0 break-words">{gauge.word}</span>
        </span>
        <span className="text-xs break-words tabular-nums">{gauge.figure}</span>
        {gauge.pct !== null && (
          <span role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={gauge.pct} className="hidden h-1.5 w-full overflow-hidden rounded-full bg-muted @xl:block">
            <span className={cn("block h-full", TONE_CLASSES[tone].dot)} style={{ width: `${gauge.pct}%` }} />
          </span>
        )}
      </button>
      {line && <div className="hidden @xl:block"><MachineSpark line={line} label={t.lineLabel(label)} {...lineProps(gauge.id, line, diskTotal)} /></div>}
      {change !== null && <p className="text-xs text-muted-foreground tabular-nums">{t.changed(fmtBytes(Math.abs(change)), change > 0)}</p>}
    </li>
  );
}

function Hardest({ facts }: { facts: MachineFacts }) {
  const t = HEAD_SAY();
  const top = hardest(facts).slice(0, TOP);
  return (
    <div id="machine-hardest" className="rounded-md border px-3 py-2">
      <h3 className="text-xs font-medium text-muted-foreground">{t.hardest}</h3>
      {!top.length ? <p className="text-sm text-muted-foreground">{t.nothingBusy}</p> : (
        <ol className="flex flex-col divide-y">
          {top.map((w) => (
            <li key={w.name} className="flex items-baseline justify-between gap-3 py-1 text-sm">
              <span className="min-w-0 truncate">{w.name}</span>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{t.core(fmtFixed(w.cpu))}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

const Loading = () => (
  <div className="flex flex-col gap-3">
    <Skeleton label={HEAD_SAY().loading} rows={2} className="px-0" />
    <div className="grid grid-cols-3 gap-2">{[0, 1, 2].map((i) => <SkeletonBar key={i} className="h-24 rounded-md @xl:h-44" />)}</div>
  </div>
);

export function MachineHead({ facts, advice, history, now, readOnly, busy, settled, pending, ignored, forceQuit, failed, onRun, onJump }: HeadProps) {
  const [cpuOpen, setCpuOpen] = useState(false);
  const t = HEAD_SAY();
  const frame = (children: React.ReactNode) => <section id="machine-head" className="@container flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-gutter">{children}</section>;
  if (!facts.sys && !failed) return frame(<Loading />);

  const v = verdict(facts, advice);
  const { tone, Icon } = LEVEL[v.level];
  const main = readOnly ? undefined : advice.find((a) => a.id === "tidy") ?? advice[0];
  const line = v.level === "good" && !settled ? t.checking : v.line;
  const lines = historyLine(history?.points ?? [], now);
  const windows = facts.sys?.platform === "other";
  const diskTotal = (facts.sys?.disks.find((d) => d.roots.includes("home")) ?? facts.sys?.disks[0])?.totalBytes ?? 0;
  const change = lines.diskChangeBytes !== null && Math.abs(lines.diskChangeBytes) >= DISK_CHANGE_BYTES ? lines.diskChangeBytes : null;
  const tidied = history?.tidied;
  return frame(
    <>
      <div className="flex flex-col gap-3 @xl:flex-row @xl:items-center">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <Icon aria-hidden className={cn("mt-0.5 size-7 shrink-0", TONE_CLASSES[tone].text)} />
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-foreground">{v.title}</h2>
            <p className="text-sm text-muted-foreground" role="status">{line}</p>
          </div>
        </div>
        {main && (
          <Button type="button" disabled={busy} onClick={() => onRun(main)} className="w-full max-w-full @xl:w-auto">
            <span className="truncate">{pending === main.id ? t.working : `${actionLabel(main, ignored, forceQuit)} · ${main.app?.name ?? fmtBytes(main.gainBytes)}`}</span>
          </Button>
        )}
      </div>
      {failed && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">
          {failed.error}
          <Button size="xs" variant="outline" onClick={failed.retry} className={TAP}>{t.retry}</Button>
        </p>
      )}
      {facts.sys && (
        <ul className={cn("grid gap-2", windows ? "grid-cols-2" : "grid-cols-3")}>
          {gauges(facts).filter((g) => !(windows && g.id === "cpu")).map((g) => (
            <Tile key={g.id} gauge={g} line={lines[g.id]} diskTotal={diskTotal} change={g.id === "disk" ? change : null}
              expanded={g.id === "cpu" ? cpuOpen : undefined} onPress={() => (g.id === "cpu" ? setCpuOpen(!cpuOpen) : onJump(g.id))} />
          ))}
        </ul>
      )}
      {windows && <p className="text-xs text-muted-foreground">{t.noCpu}</p>}
      {cpuOpen && !windows && <Hardest facts={facts} />}
      {tidied && <p className="text-xs text-muted-foreground">{t.tidied(whenText(Date.parse(tidied.at), now), tidied.size.replace(/[\d.]+/, (n) => fmtFixed(Number(n), n.includes(".") ? 1 : 0)))}</p>}
    </>,
  );
}
