// The connection this chat runs on: how much of its tokens is used, how fast, and when it is empty (docs/plans/connection-card-t2754.md).
import { ArrowRight } from "lucide-react";
import { StaleNote, type CardView } from "@/components/workspace.dock.cards.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { SkeletonBar } from "@/components/ui/skeleton.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { hostOf, lastCallText, loadMeter, stateChip } from "@/lib/claude.connection.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";
import { fmtClock, fmtInt, fmtRelative } from "@/lib/format.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { settingsHref } from "@/lib/settings.routes.ts";
import { stampOf } from "@/lib/stamp.ts";
import { useDockRead, type DockRead } from "@/lib/workspace.dock.read.ts";
import type { VerdictInput } from "@/lib/workspace.dock.verdict.ts";
import { meterTokens } from "../../claude/connection.tokens.ts";
import type { ConnMeter, ConnWindowKey } from "../../claude/connections.types.ts";
import { currentLang, words } from "../../lang/lang.ts";

const METER_POLL_MS = 15_000;
/** The levels of the host's usage warnings (ConnWarnLevel). */
const WARN_PCT = 80;
const DANGER_PCT = 95;
const SECOND_MS = 1_000;
const MINUTE_S = 60;
/** A reading younger than this is "just now". */
const FRESH_S = 5;
const WEEK_MS = 7 * 24 * 60 * 60_000;

const SAY = words(
  {
    locale: "en-GB", what: "the connection", next: "used once this chat starts", used: "used", almost: "almost used up", out: "used up",
    left: (n: string) => `${n} left`, folded: (pct: number, left: string) => `${pct}% · ${left} left`, of: (used: string, limit: string) => `${used} of ${limit} tokens`,
    speedOf: "Speed", speed: (n: string) => `${n} an hour`, idle: "nothing in the last hour", soon: "being worked out",
    outOf: "Runs out", runsOut: (when: string) => `around ${when}`, long: "in more than a week",
    central: "Limits of the central account", fiveHour: "5 hours", sevenDay: "7 days", resets: (when: string) => `refills ${when}`,
    usedBy: (who: string) => `Used by ${who}`, thisChat: "this chat", helpers: (n: number) => `${n} ${n === 1 ? "helper" : "helpers"}`, others: (n: number) => `${n} other ${n === 1 ? "chat" : "chats"}`,
    fresh: "just now", seconds: (n: number) => `${n}s ago`, updated: (age: string) => `updated ${age}`, from: (at: string) => `numbers from ${at}`, noAnswer: "the connection does not answer",
    empty: "Tokens used up", silent: "Not answering, trying again",
    paused: "this connection is paused", unlimited: "no token limit", untold: "this connection does not report its token use", login: "Claude login: its limits are in Usage",
    all: "All connections", other: "Use another connection",
  },
  {
    locale: "id-ID", what: "koneksi", next: "dipakai begitu chat ini mulai", used: "terpakai", almost: "hampir habis", out: "sudah habis",
    left: (n) => `sisa ${n}`, folded: (pct, left) => `${pct}% · sisa ${left}`, of: (used, limit) => `${used} dari ${limit} token`,
    speedOf: "Kecepatan", speed: (n) => `${n} per jam`, idle: "tidak dipakai sejam ini", soon: "sedang dihitung",
    outOf: "Habis", runsOut: (when) => `sekitar ${when}`, long: "lebih dari seminggu lagi",
    central: "Batas akun pusat", fiveHour: "5 jam", sevenDay: "7 hari", resets: (when) => `terisi lagi ${when}`,
    usedBy: (who) => `Dipakai oleh ${who}`, thisChat: "chat ini", helpers: (n) => `${n} helper`, others: (n) => `${n} chat lain`,
    fresh: "baru saja", seconds: (n) => `${n} detik lalu`, updated: (age) => `diperbarui ${age}`, from: (at) => `angka dari ${at}`, noAnswer: "koneksi tidak menjawab",
    empty: "Token habis", silent: "Tidak menjawab, dicoba lagi",
    paused: "koneksi ini dijeda", unlimited: "tanpa batas token", untold: "koneksi ini tidak melaporkan pemakaian tokennya", login: "Login Claude: batasnya ada di Usage",
    all: "Semua koneksi", other: "Pakai koneksi lain",
  },
);

const tokens = (n: number): string => meterTokens(n, currentLang());

const toneOf = (pct: number): string => (pct >= DANGER_PCT ? TONE_CLASSES.danger.text : pct >= WARN_PCT ? TONE_CLASSES.warning.text : "text-foreground");

/** A number that is not from now raises no alarm. */
const OLD = "text-muted-foreground";

const sameDay = (a: number, b: number): boolean => new Date(a).toDateString() === new Date(b).toDateString();

/** "Mon 4 Jan". */
const dayOf = (ms: number): string => new Date(ms).toLocaleDateString(SAY().locale, { weekday: "short", day: "numeric", month: "short" }).replace(",", "");

/** The numbers to draw: only of a proxy that counts, also the kept ones while it does not answer or the connection is paused. */
const quotaOf = (m: ConnMeter) => (m.entry?.kind !== "login" && m.told !== "unlimited" && m.told !== "untold" ? m.quota : null);

/** Cut, not rounded, like Settings and the warnings: 79.6% is not yet at a warning level. */
const share = (pct: number): number => Math.floor(pct);

/** What was used does not come back by itself within this time, so a proxy that fell silent is still as short as it last said. */
const SHORT_MS = 30 * 60_000;

/** Used up or nearly so. */
function shortageOf(m: ConnMeter): "out" | "almost" | null {
  const quota = m.entry && (m.told === "quota" || m.told === "late") ? quotaOf(m) : null;
  if (!quota || (m.told === "late" && Date.now() - Date.parse(quota.at) > SHORT_MS)) return null;
  return quota.left <= 0 ? "out" : share(quota.usedPct) >= DANGER_PCT ? "almost" : null;
}

/** The state beside the name. Its last call may have gone well: what was heard about its tokens since counts for more. */
function badgeOf(m: ConnMeter): { tone: ToneKey; text: string } {
  const chip = stateChip(m.entry!, true);
  if (chip.tone !== "success" && chip.tone !== "info") return chip;
  if (shortageOf(m) === "out") return { tone: "danger", text: SAY().empty };
  return m.told === "late" ? { tone: "warning", text: SAY().silent } : chip;
}

/** One question without an answer is no trouble yet: the next look may get one. */
const SILENT_MS = 2 * 60_000;

/** What the headline says about it. Silence counts once nothing was heard from it for a while, a real call that went well included. */
function troubleOf(m: ConnMeter): NonNullable<VerdictInput["connection"]> | null {
  if (!m.entry) return null;
  const heard = [m.quota?.at, m.entry.lastOk].flatMap((at) => (at ? [Date.parse(at)] : []));
  const silent = m.told === "late" && heard.every((at) => Date.now() - at > SILENT_MS);
  return shortageOf(m) ?? (silent || stateChip(m.entry, true).tone === "danger" ? "trouble" : null);
}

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

function Bar({ label, pct, old, className }: { label: string; pct: number; old?: boolean; className?: string }) {
  const width = Math.max(0, Math.min(100, pct));
  return (
    <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={width} className={cn("overflow-hidden rounded-full bg-muted", className ?? "h-1.5")}>
      <div style={{ width: `${width}%` }} className={cn("h-full rounded-full bg-current motion-safe:transition-[width] motion-safe:duration-500", old ? OLD : toneOf(pct))} />
    </div>
  );
}

function Central({ central, now, old }: { central: ConnMeter["central"]; now: number; old?: boolean }) {
  const t = SAY();
  const present = (["fiveHour", "sevenDay"] as const satisfies readonly ConnWindowKey[]).flatMap((key) => (central[key] ? [{ key, ...central[key] }] : []));
  if (!present.length) return null;
  return (
    <div className="flex flex-col gap-1.5 text-xs tabular-nums">
      <p className="text-muted-foreground">{t.central}</p>
      {present.map(({ key, pct, resetsAt }) => {
        const cut = share(pct);
        const at = resetsAt ? Date.parse(resetsAt) : NaN;
        return (
          <div key={key} className="flex flex-col gap-1">
            <p className="flex items-baseline justify-between gap-2">
              <span>{t[key]}{!Number.isNaN(at) && <span className="text-muted-foreground"> · {t.resets(sameDay(at, now) ? fmtClock(new Date(at)) : dayOf(at))}</span>}</span>
              <span className={old ? OLD : toneOf(cut)}>{cut}%</span>
            </p>
            <Bar label={`${t.central} ${t[key]}`} pct={cut} old={old} className="h-1" />
          </div>
        );
      })}
    </div>
  );
}

/** One fact: what it is above what it says. */
function Fact({ label, children }: { label: string; children: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm tabular-nums">{children}</dd>
    </div>
  );
}

/** From when the numbers are; the badge says why they are not newer. */
function ageLine(m: ConnMeter, at: string, now: number): string {
  const t = SAY();
  if (m.told !== "quota") return t.from(stampOf(at, now)?.when ?? "—");
  const age = Math.max(0, Math.floor((now - Date.parse(at)) / SECOND_MS));
  return t.updated(age < FRESH_S ? t.fresh : age < MINUTE_S ? t.seconds(age) : fmtRelative(at, now));
}

function Numbers({ meter, quota: q, chat, now }: { meter: ConnMeter; quota: NonNullable<ConnMeter["quota"]>; chat: string; now: number }) {
  const t = SAY();
  const pct = share(q.usedPct);
  const word = q.left <= 0 ? t.out : pct >= DANGER_PCT ? t.almost : null;
  const old = meter.told !== "quota";
  const ends = q.perHour === null ? t.soon : q.emptyAt && Date.parse(q.emptyAt) > now ? runOut(q.emptyAt, now) : null;
  const { managers, workers } = meter.entry!.usedBy;
  const helpers = workers.filter((w) => w.managerId === chat).length;
  const others = managers.filter((m) => m.id !== chat).length;
  const who = [managers.some((m) => m.id === chat) ? t.thisChat : "", helpers ? t.helpers(helpers) : "", others ? t.others(others) : ""].filter(Boolean).join(" · ");
  return (
    <>
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className={cn("text-2xl font-semibold tabular-nums", old ? OLD : toneOf(pct))}>{pct}%</span>
          <span className="text-xs text-muted-foreground">{t.used}</span>
          {word && <span className={cn("text-xs font-medium", old ? OLD : toneOf(DANGER_PCT))}>{word}</span>}
          <span className="ml-auto text-sm tabular-nums">{t.left(tokens(q.left))}</span>
        </div>
        <Bar label={t.used} pct={pct} old={old} />
        <p className="text-xs text-muted-foreground tabular-nums" title={t.of(fmtInt(q.used), fmtInt(q.limit))}>{t.of(tokens(q.used), tokens(q.limit))}</p>
      </div>
      {meter.told !== "paused" && q.left > 0 && <dl className="grid grid-cols-2 gap-x-3">
        <Fact label={t.speedOf}>{q.perHour === null ? t.soon : q.perHour === 0 ? t.idle : t.speed(tokens(q.perHour))}</Fact>
        {ends && <Fact label={t.outOf}>{ends}</Fact>}
      </dl>}
      <Central central={meter.central} now={now} old={old} />
      <div className="text-xs text-muted-foreground tabular-nums">
        {who && <p>{t.usedBy(who)}</p>}
        {(meter.entry!.lastOk || meter.entry!.lastError) && <p>{lastCallText(meter.entry!)}</p>}
      </div>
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
  const badge = badgeOf(meter);
  const quota = quotaOf(meter);
  const out = shortageOf(meter) === "out";
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {stale}
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="max-w-full min-w-0 truncate text-sm font-medium" title={`${e.name} · ${hostOf(e.baseUrl)}`}>{e.name}</span>
        <ToneBadge tone={badge.tone} icon={null}>{badge.text}</ToneBadge>
      </div>
      {!meter.inUse && <p className="text-xs text-muted-foreground">{t.next}</p>}
      {quota ? <Numbers meter={meter} quota={quota} chat={chat} now={now} /> : (
        <>
          <p className="text-xs text-muted-foreground">{plainLine(meter)}</p>
          <Central central={meter.central} now={now} />
        </>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-3 text-xs text-muted-foreground tabular-nums max-sm:-my-2">
        {quota && <span>{ageLine(meter, quota.at, now)}</span>}
        <a href={settingsHref("claude-code", { focus: "claude-connections" })} className={cn("inline-flex min-h-7 items-center gap-1 shrink-0 rounded hover:underline max-sm:min-h-11", out && "font-medium text-foreground", FOCUS)}>
          {out ? t.other : t.all}<ArrowRight aria-hidden className="size-3" />
        </a>
      </div>
    </div>
  );
}

/** Held under the chat's id, so a switch of chat never shows the other one's numbers. `on` false, or no chat, reads nothing. */
function useMeter(on: boolean, chat: string | undefined): DockRead<ConnMeter> {
  return useDockRead(() => loadMeter(chat!), { on: on && !!chat, ms: METER_POLL_MS, name: "card:connection", key: chat ?? "" });
}

/** `connection`: what the headline says about it. */
export function useConnectionCard(on: boolean, chat: string | undefined): CardView & Pick<VerdictInput, "connection"> {
  const read = useMeter(on, chat);
  const meter = read.data;
  const quota = meter?.entry ? quotaOf(meter) : null;
  const loading = on && !!chat && !meter && !read.fail;
  return {
    facts: { content: !!quota, still: true, absent: !chat || meter?.entry === null, loading, unread: loading, fail: read.fail, okAt: read.okAt },
    meta: quota ? SAY().folded(share(quota.usedPct), tokens(quota.left)) : meter?.entry ? plainLine(meter) : undefined,
    // Warns where the open card colours the number; an old one raises no alarm.
    warn: !read.fail && !!quota && meter?.told === "quota" && (share(quota.usedPct) >= WARN_PCT || quota.left <= 0),
    body: <ConnectionBody read={read} chat={chat ?? ""} />,
    connection: meter ? troubleOf(meter) : null,
  };
}

/** The same card in the large layer. */
export function ConnectionPanel({ chat }: { chat?: string }) {
  return <ConnectionBody read={useMeter(true, chat)} chat={chat ?? ""} />;
}
