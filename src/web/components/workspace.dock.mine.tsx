import { useId, useState } from "react";
import type { Journey } from "../../board/journey.types.ts";
import { Tabs } from "@/components/ui/tabs.tsx";
import { cardCount, type CardCount, type CardView } from "@/components/workspace.dock.cards.tsx";
import { fmtInt } from "@/lib/format.ts";
import { dockTitles } from "@/lib/workspace.layout.ts";
import { useHeld } from "@/lib/held.use.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { list: "My work", one: "thing", many: "things", of: (done: number, total: number) => `${done} of ${total}`, progress: (title: string) => `Progress of ${title}` },
  { list: "Pekerjaan saya", one: "hal", many: "hal", of: (done, total) => `${fmtInt(done)} dari ${fmtInt(total)}`, progress: (title) => `Kemajuan ${title}` },
);

/** The requests part may bring the board's journeys, for the progress bar. */
export type RequestsPart = CardView & { journeys?: readonly Journey[] };

/** The request to show progress of: an unfinished one with steps, one being worked on first. */
export function progressOf(journeys: readonly Journey[] = []): Journey | undefined {
  const open = journeys.filter((j) => j.state !== "done" && !j.held && j.total > 1 && j.done < j.total);
  return open.find((j) => j.state === "working") ?? open[0];
}

function Progress({ j }: { j: Journey }) {
  const text = SAY().of(j.done, j.total);
  return (
    <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
      <span title={j.title} className="max-w-[50%] min-w-0 truncate">{j.title}</span>
      <span role="progressbar" aria-label={SAY().progress(j.title)} aria-valuemin={0} aria-valuemax={j.total} aria-valuenow={j.done} aria-valuetext={text} className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted">
        <span className="block h-full rounded-full bg-tone-success-fg" style={{ width: `${Math.round((j.done / j.total) * 100)}%` }} />
      </span>
      <span className="shrink-0">{text}</span>
    </div>
  );
}

type TabId = "requests" | "work";

/** His two lists under tabs; only the chosen one is mounted. */
function MineTabs({ work, requests, progress }: { work: CardView; requests: CardView; progress?: Journey }) {
  const idBase = useId();
  const chosen = useHeld<TabId>("ui:mine.tab");
  const [settled, setSettled] = useState<TabId | null>(null);
  const first: TabId = requests.facts.content && !requests.facts.still ? "requests" : "work";
  // Settled once the requests are read, so the tabs do not switch under his pointer later.
  if (settled === null && !requests.facts.loading) setSettled(first);
  const active = chosen.data ?? settled ?? first;
  const part = active === "requests" ? requests : work;
  const titles = dockTitles();
  return (
    <>
      <Tabs<TabId> label={SAY().list} idBase={idBase} value={active} onChange={chosen.hold} variant="segment" dense end={part.tool}
        items={[{ id: "requests", label: titles.requests, count: requests.count?.n }, { id: "work", label: titles.work, count: work.count?.n }]} />
      {progress && <Progress j={progress} />}
      <div role="tabpanel" id={`${idBase}-panel-${active}`} aria-labelledby={`${idBase}-tab-${active}`} className="flex min-w-0 flex-col gap-2">{part.body}</div>
    </>
  );
}

/** The two parts' numbers as one. */
function bothCount(a?: CardCount, b?: CardCount): CardCount | undefined {
  if (!a || !b) return a ?? b;
  return cardCount(a.n + b.n, SAY().one, SAY().many, { more: a.more || b.more, warn: a.warn || b.warn });
}

/** "My work": Tasks and My requests as one card. With one of them given there are no tabs. */
export function mineCard(work?: CardView, requests?: RequestsPart): CardView {
  const progress = progressOf(requests?.journeys);
  const line = progress && `${progress.title} · ${SAY().of(progress.done, progress.total)}`;
  if (!work || !requests) {
    const only = work ?? requests;
    if (!only) return { facts: { content: false }, body: null };
    return { ...only, meta: line ?? only.meta, body: progress ? <><Progress j={progress} />{only.body}</> : only.body };
  }
  const parts = [requests, work];
  const failed = parts.find((p) => p.facts.fail);
  const read = parts.flatMap((p) => (p.facts.okAt ? [p.facts.okAt] : []));
  return {
    facts: {
      content: parts.some((p) => p.facts.content),
      still: parts.every((p) => !p.facts.content || p.facts.still),
      loading: parts.some((p) => p.facts.loading),
      unread: parts.some((p) => p.facts.unread),
      fail: failed?.facts.fail ?? null,
      okAt: failed ? failed.facts.okAt : read.length ? Math.min(...read) : null,
    },
    count: bothCount(requests.count, work.count),
    meta: line ?? parts.map((p) => p.meta).filter(Boolean).join(" · "),
    toast: <>{requests.toast}{work.toast}</>,
    body: <MineTabs work={work} requests={requests} progress={progress} />,
  };
}
