// The head of the Machine page: is it fine, the one thing to press, three live gauges and what the app did by itself.
import { useState } from "react";
import { Activity, CircleCheck, CircleHelp, Cpu, HardDrive, MemoryStick, OctagonAlert, TriangleAlert, type LucideIcon } from "lucide-react";
import type { MachineHistory } from "../../server/machine.types.ts";
import { TAP } from "@/components/claude.ui.tsx";
import { MachineSpark } from "@/components/machine.spark.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Skeleton, SkeletonBar } from "@/components/ui/skeleton.tsx";
import { VerdictLine } from "@/components/verdict.line.tsx";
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
const GAUGE_ICON: Record<Gauge["id"], LucideIcon> = { memory: MemoryStick, cpu: Cpu, disk: HardDrive };
/** A change in free disk space worth saying. */
const DISK_CHANGE_BYTES = 1024 ** 3;
const TOP = 3;

export interface HeadProps {
  facts: MachineFacts; advice: readonly Advice[]; history: MachineHistory | null; now: number;
  /** False while a source of suggestions is still loading. */
  settled: boolean;
  /** The system reading failed and there is none. */
  failed?: { error: string; retry: () => void };
  onJump: (section: "memory" | "disk" | "advice") => void;
}

interface TileProps {
  gauge: Gauge; line: Line | null; diskTotal: number; change: number | null; expanded?: boolean;
  /** Absent: there is nothing more to open. */
  onPress?: () => void;
}
const TILE_ROW = "flex min-h-11 min-w-0 flex-wrap content-center items-center gap-x-2 gap-y-1 rounded-md text-left @md:flex-col @md:content-start @md:items-start";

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
  // Processor load can pass 100% (work waiting for a core); a lay reader reads that as a mistake.
  const share = (pct: number) => Math.min(100, Math.round(pct));
  const say = id === "memory" ? t.fullest : t.busiest;
  return {
    level: (pct: number) => Math.min(100, pct) / 100,
    summary: say(clockText(line.fullest.at), `${share(line.fullest.value)}%`),
    text: (when: string, pct: number) => t.at(when, `${share(pct)}%`),
  };
}

function Tile({ gauge, line, diskTotal, change, expanded, onPress }: TileProps) {
  const t = HEAD_SAY();
  const { tone, Icon } = LEVEL[gauge.level];
  const label = t.label[gauge.id];
  const GaugeIcon = GAUGE_ICON[gauge.id];
  const spark = line && lineProps(gauge.id, line, diskTotal);
  const reading = (
    <>
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><GaugeIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{label}</span>
      <span className={cn("flex items-center gap-1 text-sm font-semibold", TONE_CLASSES[tone].text)}>
        <Icon aria-hidden className="size-4 shrink-0" />
        {gauge.word}
      </span>
      <span className="ml-auto text-xs tabular-nums @md:ml-0">{gauge.figure}</span>
      {gauge.pct !== null && (
        <span role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={gauge.pct} className="block h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <span className={cn("block h-full", TONE_CLASSES[tone].dot)} style={{ width: `${gauge.pct}%` }} />
        </span>
      )}
    </>
  );
  // The hover colour is the tile's, so it reaches its edges. Stacked rows on a phone, three columns from @md.
  return (
    <li data-gauge={gauge.id} className="flex min-w-0 flex-col gap-1 rounded-md bg-foreground/[0.04] p-2 has-[>button:active]:bg-foreground/10 has-[>button:hover]:bg-foreground/[0.07] @xl:p-3">
      {onPress
        ? <button type="button" onClick={onPress} aria-expanded={expanded} className={cn(TILE_ROW, "cursor-pointer focus-ring")}>{reading}</button>
        : <div className={TILE_ROW}>{reading}</div>}
      {line && spark && (
        <>
          <div className="hidden @xl:block"><MachineSpark line={line} label={t.lineLabel(label)} {...spark} /></div>
          <p className="text-xs text-muted-foreground tabular-nums @xl:hidden">{spark.summary}</p>
        </>
      )}
      {change !== null && <p className="text-xs text-muted-foreground tabular-nums">{t.changed(fmtBytes(Math.abs(change)), change > 0)}</p>}
    </li>
  );
}

function Hardest({ facts }: { facts: MachineFacts }) {
  const t = HEAD_SAY();
  const top = hardest(facts).slice(0, TOP);
  return (
    <div id="machine-hardest" className="rounded-md bg-foreground/[0.04] px-3 py-2">
      <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Activity aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{t.hardest}</h3>
      {!top.length ? <p className="text-sm text-muted-foreground">{t.nothingBusy}</p> : (
        <ol className="flex flex-col gap-1">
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
    <div className="grid grid-cols-1 gap-2 @md:grid-cols-3">{[0, 1, 2].map((i) => <SkeletonBar key={i} className="h-24 rounded-md @xl:h-44" />)}</div>
  </div>
);

export function MachineHead({ facts, advice, history, now, settled, failed, onJump }: HeadProps) {
  const [cpuOpen, setCpuOpen] = useState(false);
  const t = HEAD_SAY();
  const frame = (children: React.ReactNode) => <section id="machine-head" className="@container flex min-w-0 flex-col gap-3 rounded-lg bg-card p-gutter">{children}</section>;
  if (!facts.sys && !failed) return frame(<Loading />);

  const v = verdict(facts, advice);
  const line = v.level === "good" && !settled ? t.checking : v.line;
  const lines = historyLine(history?.points ?? [], now);
  // Windows lists no processes, and may not report its processor: then it has no tile.
  const windows = facts.sys?.platform === "other";
  const tiles = gauges(facts).filter((g) => !(windows && g.id === "cpu" && g.level === "unknown"));
  const noCpu = !tiles.some((g) => g.id === "cpu");
  const press = (id: Gauge["id"]) => (id !== "cpu" ? () => onJump(id) : windows ? undefined : () => setCpuOpen(!cpuOpen));
  const diskTotal = (facts.sys?.disks.find((d) => d.roots.includes("home")) ?? facts.sys?.disks[0])?.totalBytes ?? 0;
  const change = lines.diskChangeBytes !== null && Math.abs(lines.diskChangeBytes) >= DISK_CHANGE_BYTES ? lines.diskChangeBytes : null;
  const tidied = history?.tidied;
  return frame(
    <>
      <VerdictLine size="card" level={v.level} title={v.title} line={line} busy={v.level === "good" && !settled}
        action={v.go && <Button type="button" size="sm" variant="outline" className={TAP} onClick={() => onJump(v.go!)}>{v.go === "disk" ? t.seeDisk : t.seeAdvice}</Button>} />
      {failed && (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">
          {failed.error}
          <Button size="xs" variant="outline" onClick={failed.retry} className={TAP}>{t.retry}</Button>
        </p>
      )}
      {facts.sys && (
        <ul className={cn("grid grid-cols-1 gap-2", noCpu ? "@md:grid-cols-2" : "@md:grid-cols-3")}>
          {tiles.map((g) => (
            <Tile key={g.id} gauge={g} line={lines[g.id]} diskTotal={diskTotal} change={g.id === "disk" ? change : null}
              expanded={g.id === "cpu" && !windows ? cpuOpen : undefined} onPress={press(g.id)} />
          ))}
        </ul>
      )}
      {facts.sys && noCpu && <p className="text-xs text-muted-foreground">{t.noCpu}</p>}
      {cpuOpen && !windows && <Hardest facts={facts} />}
      {tidied && <p className="text-xs text-muted-foreground">{t.tidied(whenText(Date.parse(tidied.at), now), tidied.size.replace(/[\d.]+/, (n) => fmtFixed(Number(n), n.includes(".") ? 1 : 0)))}</p>}
    </>,
  );
}
