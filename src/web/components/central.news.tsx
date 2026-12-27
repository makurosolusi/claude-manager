import { useEffect, useRef, useState } from "react";
import { Ban, CircleAlert, Clock, Radio, Send, type LucideIcon } from "lucide-react";
import { ProjectName } from "@/components/name.mark.tsx";
import { Pager, usePager } from "@/components/pager.tsx";
import { SHOW_MORE_WIDGET } from "@/components/show.more.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { RelativeTime } from "@/components/relative.time.tsx";
import { fmtRelative } from "@/lib/format.ts";
import type { CentralNews, CentralProject } from "../../host/host.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { words } from "../../lang/lang.ts";

// #508 Every news item the managers sent and what became of it (docs/plans/telegram-one-voice.md), waiting first as the
// answer gives it. A row opens only when its text does not fit one line.

const SAY = words(
  {
    news: "News",
    waiting: "Waits for the next summary", bundled: "Sent in a summary", direct: "Sent directly", unsent: "Not sent to Telegram",
    held: { central: "Central looks at it first", off: "You turned this kind off", own: "Your own change", stale: "Telegram was not connected for 24 hours", failed: "Not delivered: Telegram refused it", settled: "Already settled before it was sent" },
  },
  {
    news: "Kabar",
    waiting: "Menunggu rangkuman berikutnya", bundled: "Terkirim dalam rangkuman", direct: "Terkirim langsung", unsent: "Tidak dikirim ke Telegram",
    held: { central: "Central menilai dulu", off: "Jenis kabar ini Anda matikan", own: "Perubahan Anda sendiri", stale: "Telegram tidak terhubung selama 24 jam", failed: "Tidak sampai: ditolak Telegram", settled: "Sudah beres sebelum terkirim" },
  },
);

/** Longer than this is taken to overflow one line until the row is measured. */
const LINE_CHARS = 40;
const ROW = "flex min-h-11 w-full min-w-0 flex-col items-start gap-1 rounded-md px-2 py-2 text-left";

function chipOf(n: CentralNews, ago: (at: number) => string): { label: string; tone: ToneKey; icon: LucideIcon } {
  const t = SAY();
  if (n.state === "waiting") return { label: t.waiting, tone: "info", icon: Clock };
  if (n.state === "direct") return { label: t.direct, tone: "success", icon: Send };
  if (n.state === "bundled") return { label: n.sentAt === null || ago(n.sentAt) === ago(n.at) ? t.bundled : `${t.bundled} · ${ago(n.sentAt)}`, tone: "success", icon: Send };
  const r = n.reason;
  return { label: r === "central" || r === "off" || r === "own" || r === "stale" || r === "failed" || r === "settled" ? t.held[r] : t.unsent, tone: "neutral", icon: r === "failed" ? CircleAlert : Ban };
}

function NewsRow({ item, who, ago }: { item: CentralNews; who: { manager?: string; project: string }; ago: (at: number) => string }) {
  const chip = chipOf(item, ago);
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(() => item.text.includes("\n") || item.text.length > LINE_CHARS);
  const line = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = line.current;
    if (!el || open) return;
    // A row that is not laid out (a closed drawer) has no width to judge by.
    const fit = () => { if (el.clientWidth) setMore(item.text.includes("\n") || el.scrollWidth > el.clientWidth); };
    fit();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    return () => watch.disconnect();
  }, [item.text, open, more]);
  const body = (
    <>
      <span ref={line} className={`max-w-full self-stretch text-sm [overflow-wrap:anywhere] ${open ? "whitespace-pre-wrap" : "truncate"}`}>{item.text}</span>
      <span className="flex max-w-full items-baseline gap-1 text-xs text-muted-foreground">{who.manager && <span className="truncate">{who.manager} ·</span>}<ProjectName name={who.project} /><span className="shrink-0">· <RelativeTime iso={new Date(item.at).toISOString()} clock /></span></span>
      <ToneBadge tone={chip.tone} icon={chip.icon} wrap>{chip.label}</ToneBadge>
    </>
  );
  return (
    <li className="min-w-0">
      {more
        ? <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className={`${ROW} focus-ring hover:bg-surface-hover`}>{body}</button>
        : <div className={ROW}>{body}</div>}
    </li>
  );
}

interface Props {
  news: readonly CentralNews[];
  /** Where a manager's name comes from: its live row, else the project list. */
  rows: readonly ManagerRow[];
  projects: readonly CentralProject[];
  now: number;
}

export function CentralNewsList({ news, rows, projects, now }: Props) {
  const t = SAY();
  const { visible, pager } = usePager(news, SHOW_MORE_WIDGET);
  // The age alone: with a clock the chip wraps on a narrow phone and leaves the time on a line of its own.
  const ago = (at: number) => fmtRelative(new Date(at).toISOString(), now);
  const who = (n: CentralNews) => {
    const row = rows.find((r) => r.id === n.managerId);
    const name = row ? row.label ?? row.name : projects.find((p) => p.manager?.id === n.managerId)?.manager?.label;
    return { manager: name && name !== n.project ? name : undefined, project: n.project };
  };
  if (!news.length) return null;
  return (
    <section aria-label={t.news} className="flex min-w-0 flex-col gap-1">
      <h2 className="flex items-center gap-1.5 px-2 text-sm font-semibold"><Radio aria-hidden className="size-4 shrink-0 text-muted-foreground" />{t.news}</h2>
      <ul className="flex min-w-0 flex-col gap-1">
        {visible.map((n) => <NewsRow key={n.id} item={n} who={who(n)} ago={ago} />)}
      </ul>
      <Pager {...pager} label={t.news} className="px-2" />
    </section>
  );
}
