// The connection this chat runs on: how much of its tokens is used, how fast, and when it is empty (docs/plans/connection-card-t2754.md).
import { ArrowRight } from "lucide-react";
import { StaleNote, type CardView } from "@/components/workspace.dock.cards.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { SkeletonBar } from "@/components/ui/skeleton.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { hostOf, loadMeter, stateChip } from "@/lib/claude.connection.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { fmtClock, fmtInt, fmtRelative } from "@/lib/format.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { settingsHref } from "@/lib/settings.routes.ts";
import { stampOf } from "@/lib/stamp.ts";
import { useDockRead, type DockRead } from "@/lib/workspace.dock.read.ts";
import { meterTokens } from "../../claude/connection.tokens.ts";
import type { ConnMeter, ConnWindowKey } from "../../claude/connections.types.ts";
import { currentLang, words } from "../../lang/lang.ts";

const METER_POLL_MS = 15_000;
/** The levels of the host's usage warnings (ConnWarnLevel). */
const WARN_PCT = 80;
const DANGER_PCT = 95;
const SECOND_MS = 1_000;
const MINUTE_S = 60;
const WEEK_MS = 7 * 24 * 60 * 60_000;

const SAY = words(
  {
    locale: "en-GB", what: "the connection", next: "the next chat starts on this one", used: "used", almost: "almost used up", out: "used up",
    left: (n: string) => `${n} left`, folded: (pct: number, left: string) => `${pct}% used · ${left} left`, of: (used: string, limit: string) => `${used} of ${limit} tokens`,
    speed: (n: string) => `about ${n} an hour`, idle: "nothing used in the last hour", noSpeed: "speed not known yet",
    runsOut: (when: string) => `runs out around ${when}`, long: "lasts more than a week at this speed",
    central: "Central account", fiveHour: "5 hours", sevenDay: "7 days", resets: (when: string) => `resets ${when}`,
    thisChat: "this chat", helpers: (n: number) => `${n} ${n === 1 ? "helper" : "helpers"}`, others: (n: number) => `${n} other ${n === 1 ? "chat" : "chats"}`,
    seconds: (n: number) => `${n}s ago`, updated: (age: string) => `updated ${age}`, late: (at: string) => `the proxy did not answer just now · numbers from ${at}`, noAnswer: "the proxy did not answer just now",
    paused: "this connection is paused", unlimited: "no token limit", untold: "this connection does not report its token use", login: "Claude login: its limits are in Usage",
    all: "All connections",
  },
  {
    locale: "id-ID", what: "koneksi", next: "chat berikutnya mulai memakai yang ini", used: "terpakai", almost: "hampir habis", out: "sudah habis",
    left: (n) => `sisa ${n}`, folded: (pct, left) => `${pct}% terpakai · sisa ${left}`, of: (used, limit) => `${used} dari ${limit} token`,
    speed: (n) => `kira-kira ${n} per jam`, idle: "tidak ada pemakaian sejam terakhir", noSpeed: "kecepatan belum diketahui",
    runsOut: (when) => `habis sekitar ${when}`, long: "cukup lebih dari seminggu dengan kecepatan ini",
    central: "Akun pusat", fiveHour: "5 jam", sevenDay: "7 hari", resets: (when) => `reset ${when}`,
    thisChat: "chat ini", helpers: (n) => `${n} helper`, others: (n) => `${n} chat lain`,
    seconds: (n) => `${n} detik lalu`, updated: (age) => `diperbarui ${age}`, late: (at) => `proxy baru saja tidak menjawab · angka dari ${at}`, noAnswer: "proxy baru saja tidak menjawab",
    paused: "koneksi ini dijeda", unlimited: "tanpa batas token", untold: "koneksi ini tidak melaporkan pemakaian tokennya", login: "Login Claude: batasnya ada di Usage",
    all: "Semua koneksi",
  },
);

const tokens = (n: number): string => meterTokens(n, currentLang());

const toneOf = (pct: number): string => (pct >= DANGER_PCT ? TONE_CLASSES.danger.text : pct >= WARN_PCT ? TONE_CLASSES.warning.text : "text-foreground");

const sameDay = (a: number, b: number): boolean => new Date(a).toDateString() === new Date(b).toDateString();

/** "Mon 4 Jan". */
const dayOf = (ms: number): string => new Date(ms).toLocaleDateString(SAY().locale, { weekday: "short", day: "numeric", month: "short" }).replace(",", "");

/** The numbers to draw: only of a proxy that counts, also the kept ones while it does not answer. */
const quotaOf = (m: ConnMeter) => (m.entry?.kind !== "login" && (m.told === "quota" || m.told === "late") ? m.quota : null);

/** The one line of a connection without numbers. */
function plainLine(m: ConnMeter): string {
  const t = SAY();
  if (m.entry?.kind === "login") return t.login;
  if (m.told === "paused") return t.paused;
  if (m.told === "unlimited") return t.unlimited;
  return m.told === "late" ? t.noAnswer : t.untold;
}

function runOut(emptyAt: string, now: number): string {
  const at = Date.parse(emptyAt);
  if (sameDay(at, now)) return SAY().runsOut(fmtClock(new Date(at)));
  return at - now <= WEEK_MS ? SAY().runsOut(`${dayOf(at)} ${fmtClock(new Date(at))}`) : SAY().long;
}

function Bar({ label, pct, className }: { label: string; pct: number; className?: string }) {
  const width = Math.max(0, Math.min(100, pct));
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={width} className={cn("overflow-hidden rounded-full bg-muted", className ?? "h-1.5")}>
      <div style={{ width: `${width}%` }} className={cn("h-full rounded-full bg-current motion-safe:transition-[width] motion-safe:duration-500", toneOf(pct))} />
    </div>
  );
}

function Central({ central, now }: { central: ConnMeter["central"]; now: number }) {
  const t = SAY();
  const present = (["fiveHour", "sevenDay"] as const satisfies readonly ConnWindowKey[]).flatMap((key) => (central[key] ? [{ key, ...central[key] }] : []));
  return present.map(({ key, pct, resetsAt }, i) => {
    const at = resetsAt ? Date.parse(resetsAt) : NaN;
    const parts = [i === 0 ? t.central : "", `${t[key]} ${Math.round(pct)}%`, Number.isNaN(at) ? "" : t.resets(sameDay(at, now) ? fmtClock(new Date(at)) : dayOf(at))];
    return (
      <div key={key} className="flex flex-col gap-1 text-xs text-muted-foreground">
        <p>{parts.filter(Boolean).join(" · ")}</p>
        <Bar label={`${t.central} ${t[key]}`} pct={Math.round(pct)} className="h-1" />
      </div>
    );
  });
}

function Numbers({ meter, chat, now }: { meter: ConnMeter; chat: string; now: number }) {
  const t = SAY();
  const q = quotaOf(meter)!;
  const pct = Math.round(q.usedPct);
  const word = q.left <= 0 ? t.out : pct >= DANGER_PCT ? t.almost : null;
  const { managers, workers } = meter.entry!.usedBy;
  const helpers = workers.filter((w) => w.managerId === chat).length;
  const others = managers.filter((m) => m.id !== chat).length;
  const who = [managers.some((m) => m.id === chat) ? t.thisChat : "", helpers ? t.helpers(helpers) : "", others ? t.others(others) : ""].filter(Boolean).join(" · ");
  const age = Math.max(0, Math.floor((now - Date.parse(q.at)) / SECOND_MS));
  const foot = meter.told === "late" ? t.late(stampOf(q.at, now)?.when ?? "—") : t.updated(age < MINUTE_S ? t.seconds(age) : fmtRelative(q.at, now));
  return (
    <>
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className={cn("text-2xl font-semibold tabular-nums", toneOf(pct))}>{pct}%</span>
          <span className="text-xs text-muted-foreground">{t.used}</span>
          {word && <span className={cn("text-xs font-medium", toneOf(DANGER_PCT))}>{word}</span>}
          <span className="ml-auto text-sm tabular-nums">{t.left(tokens(q.left))}</span>
        </div>
        <Bar label={t.used} pct={pct} />
      </div>
      <p className="text-xs tabular-nums" title={t.of(fmtInt(q.used), fmtInt(q.limit))}>{t.of(tokens(q.used), tokens(q.limit))}</p>
      <div className="text-xs text-muted-foreground tabular-nums">
        <p>{q.perHour === null ? t.noSpeed : q.perHour === 0 ? t.idle : t.speed(tokens(q.perHour))}</p>
        {q.left > 0 && q.emptyAt && <p>{runOut(q.emptyAt, now)}</p>}
      </div>
      <Central central={meter.central} now={now} />
      {who && <p className="text-xs text-muted-foreground tabular-nums">{who}</p>}
      <p className="text-xs text-muted-foreground tabular-nums">{foot}</p>
    </>
  );
}

function ConnectionBody({ read, chat }: { read: DockRead<ConnMeter>; chat: string }) {
  const now = useNow(SECOND_TICK_MS);
  const t = SAY();
  const meter = read.data;
  const stale = <StaleNote what={t.what} facts={read} onRetry={() => void read.reload()} />;
  if (!meter?.entry) return <>{stale}{!meter && !read.fail && <SkeletonBar className="h-3.5 w-2/3" />}</>;
  const e = meter.entry;
  const chip = stateChip(e, true);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {stale}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="max-w-full min-w-0 truncate text-sm font-medium" title={`${e.name} · ${hostOf(e.baseUrl)}`}>{e.name}</span>
        <ToneBadge tone={chip.tone} icon={null}>{chip.text}</ToneBadge>
      </div>
      {!meter.inUse && <p className="text-xs text-muted-foreground">{t.next}</p>}
      {quotaOf(meter) ? <Numbers meter={meter} chat={chat} now={now} /> : (
        <>
          <p className="text-xs text-muted-foreground">{plainLine(meter)}</p>
          <Central central={meter.central} now={now} />
        </>
      )}
      <a href={settingsHref("claude-code", { focus: "claude-connections" })} className={cn("inline-flex min-h-7 items-center gap-1 self-start rounded text-xs text-muted-foreground hover:underline max-sm:min-h-11", FOCUS)}>
        {t.all}<ArrowRight aria-hidden className="size-3" />
      </a>
    </div>
  );
}

/** Held under the chat's id, so a switch of chat never shows the other one's numbers. `on` false, or no chat, reads nothing. */
function useMeter(on: boolean, chat: string | undefined): DockRead<ConnMeter> {
  return useDockRead(() => loadMeter(chat!), { on: on && !!chat, ms: METER_POLL_MS, name: "card:connection", key: chat ?? "" });
}

export function useConnectionCard(on: boolean, chat: string | undefined): CardView {
  const read = useMeter(on, chat);
  const meter = read.data;
  const quota = meter?.entry ? quotaOf(meter) : null;
  const loading = on && !!chat && !meter && !read.fail;
  return {
    facts: { content: !!quota, still: true, absent: !chat || meter?.entry === null, loading, unread: loading, fail: read.fail, okAt: read.okAt },
    meta: quota ? SAY().folded(Math.round(quota.usedPct), tokens(quota.left)) : meter?.entry ? plainLine(meter) : undefined,
    body: <ConnectionBody read={read} chat={chat ?? ""} />,
  };
}

/** The same card in the large layer. */
export function ConnectionPanel({ chat }: { chat?: string }) {
  return <ConnectionBody read={useMeter(true, chat)} chat={chat ?? ""} />;
}
