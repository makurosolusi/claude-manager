import { useEffect, useRef, useState } from "react";
import { SHOW_MORE_PANEL, SHOW_MORE_WIDGET, ShowMore, useShowMore } from "@/components/show.more.tsx";
import { StatusPill } from "@/components/status.pill.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { fmtRelative } from "@/lib/format.ts";
import type { CentralNews, CentralProject } from "../../host/host.types.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { words } from "../../lang/lang.ts";

// #508 Every news item the managers sent and what became of it (docs/plans/telegram-one-voice.md), waiting first as the
// answer gives it. A row opens only when its text does not fit one line.

const SAY = words(
  {
    news: "News", none: "No news yet.",
    waiting: "Waits for the next summary", bundled: "Sent in a summary", direct: "Sent directly", unsent: "Not sent to Telegram",
    held: { central: "Central looks at it first", off: "You turned this kind off", own: "Your own change", stale: "Telegram was not connected for 24 hours", failed: "Not delivered: Telegram refused it", settled: "Already settled before it was sent" },
  },
  {
    news: "Kabar", none: "Belum ada kabar.",
    waiting: "Menunggu rangkuman berikutnya", bundled: "Terkirim dalam rangkuman", direct: "Terkirim langsung", unsent: "Tidak dikirim ke Telegram",
    held: { central: "Central menilai dulu", off: "Jenis kabar ini Anda matikan", own: "Perubahan Anda sendiri", stale: "Telegram tidak terhubung selama 24 jam", failed: "Tidak sampai: ditolak Telegram", settled: "Sudah beres sebelum terkirim" },
  },
);

/** Longer than this is taken to overflow one line until the row is measured. */
const LINE_CHARS = 40;
const ROW = "flex min-h-11 w-full min-w-0 flex-col items-start gap-1 rounded-md px-2 py-2 text-left";

function chipOf(n: CentralNews, ago: (at: number) => string): { label: string; tone: ToneKey } {
  const t = SAY();
  if (n.state === "waiting") return { label: t.waiting, tone: "info" };
  if (n.state === "direct") return { label: t.direct, tone: "success" };
  if (n.state === "bundled") return { label: n.sentAt === null ? t.bundled : `${t.bundled} · ${ago(n.sentAt)}`, tone: "success" };
  const r = n.reason;
  return { label: r === "central" || r === "off" || r === "own" || r === "stale" || r === "failed" || r === "settled" ? t.held[r] : t.unsent, tone: "neutral" };
}

function NewsRow({ item, who, ago }: { item: CentralNews; who: string; ago: (at: number) => string }) {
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
      <span className="max-w-full truncate text-xs text-muted-foreground">{who} · {ago(item.at)}</span>
      <StatusPill className="h-auto min-h-6 max-w-full whitespace-normal" status={{ key: "idle", act: null, ...chipOf(item, ago) }} />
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
  const { visible, left, more } = useShowMore(news, { initial: SHOW_MORE_WIDGET, step: SHOW_MORE_PANEL });
  const ago = (at: number) => fmtRelative(new Date(at).toISOString(), now);
  const who = (n: CentralNews) => {
    const row = rows.find((r) => r.id === n.managerId);
    const name = row ? row.label ?? row.name : projects.find((p) => p.manager?.id === n.managerId)?.manager?.label;
    return name && name !== n.project ? `${name} · ${n.project}` : n.project;
  };
  return (
    <section aria-label={t.news} className="flex min-w-0 flex-col gap-1">
      <h2 className="px-2 text-sm font-semibold">{t.news}</h2>
      {news.length === 0 && <p className="px-2 text-xs text-muted-foreground">{t.none}</p>}
      <ul className="flex min-w-0 flex-col divide-y">
        {visible.map((n) => <NewsRow key={n.id} item={n} who={who(n)} ago={ago} />)}
      </ul>
      <ShowMore left={left} onMore={more} />
    </section>
  );
}
