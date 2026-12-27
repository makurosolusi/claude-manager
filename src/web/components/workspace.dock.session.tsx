import { useState } from "react";
import { Brain, ChevronRight, Clock, Coins, Cpu } from "lucide-react";
import { Mark } from "@/components/workspace.dock.marks.tsx";
import { WIDGET_INSET } from "@/components/workspace.dock.cards.tsx";
import { RulesLine } from "@/components/workspace.dock.rules.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { leftTone } from "@/components/workspace.team.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtModel, fmtUsd } from "@/lib/format.ts";
import { todayLine } from "@/lib/budget.model.ts";
import { useNow } from "@/lib/now.ts";
import { FAMILY_LABEL, modelFamily } from "@/lib/model.tier.ts";
import { rerouteNote } from "@/lib/reroute.ts";
import { asOf } from "@/lib/workspace.dock.read.ts";
import { useSessionNumbers, type SessionData } from "@/lib/workspace.session.numbers.ts";
import { contextLeft } from "@/lib/workspace.team.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    // What the Cost row measures: the CLI's running `total_cost_usd` for this chat's Claude process, priced from tokens (not a bill).
    costTip: "Estimated from token prices: the total for this chat since its Claude process started, helpers included. Not your bill.",
    memoryTip: "How much more this chat can hold before older messages are summarised",
    model: "Model", memory: "Memory left", unknown: "not reported yet", cost: "Cost so far (est.)", lastRun: (at: string) => `Memory and cost ${at}, when this chat last ran.`,
    chat: "This chat: ", left: (pct: number) => `${pct}% memory left`, ownCost: (usd: string) => `this chat ${usd}`,
  },
  {
    costTip: "Perkiraan dari harga token: total chat ini sejak proses Claude-nya mulai, termasuk helper. Bukan tagihan Anda.",
    memoryTip: "Seberapa banyak lagi yang bisa ditampung chat ini sebelum pesan lama diringkas",
    model: "Model", memory: "Sisa ingatan", unknown: "belum dilaporkan", cost: "Biaya sejauh ini (perkiraan)", lastRun: (at) => `Ingatan dan biaya ${at}, saat chat ini terakhir berjalan.`,
    chat: "Chat ini: ", left: (pct) => `sisa ingatan ${pct}%`, ownCost: (usd) => `chat ini ${usd}`,
  },
);

/** "claude-opus-4-7-20260101" → "Opus 4.7"; a model outside the known families keeps its short id. */
export function modelName(model: string | undefined): string {
  const family = model ? modelFamily(model) : "other";
  if (!model || family === "other") return fmtModel(model);
  const version = fmtModel(model).match(/(\d+)-(\d+)\s*$|(\d+)\s*$/);
  return [FAMILY_LABEL[family], version ? (version[3] ?? `${version[1]}.${version[2]}`) : ""].filter(Boolean).join(" ");
}

/** True when another model answered; a bare alias ("opus", "sonnet[1m]") is met by any model of that family. */
export function isRerouted(requested: string, served: string): boolean {
  const alias = requested.toLowerCase().replace(/\[1m\]$/, "");
  if (alias === "opus" || alias === "sonnet" || alias === "haiku" || alias === "fable") return modelFamily(served) !== alias;
  return modelName(served) !== modelName(requested);
}

type Numbers = SessionData & { at?: number };

/** This chat: the model, the memory left as a bar, and what this chat cost so far (workers included). */
export function SessionBody({ session: s }: { session: Numbers }) {
  const left = contextLeft(s.usedPct);
  const row = "flex min-w-0 items-center justify-between gap-3";
  const t = SAY();
  return (
    <dl className="flex flex-col gap-3 text-sm">
      <div className={row}><dt className="shrink-0 text-xs text-muted-foreground"><Mark icon={Cpu} />{t.model}</dt><dd className="min-w-0 truncate" title={s.model && s.requested && isRerouted(s.requested, s.model) ? rerouteNote(s.requested, s.model) : undefined}>{modelName(s.model)}</dd></div>
      {left === null ? (
        <div className={row}><dt className="text-xs text-muted-foreground" title={t.memoryTip}><Mark icon={Brain} />{t.memory}</dt><dd className="text-muted-foreground" title={t.memoryTip}>{t.unknown}</dd></div>
      ) : (
        <div className="flex flex-col gap-1">
          <div className={row}><dt className="text-xs text-muted-foreground" title={t.memoryTip}><Mark icon={Brain} />{t.memory}</dt><dd className={cn("tabular-nums", leftTone(left))} title={t.memoryTip}>{left}%</dd></div>
          <div role="meter" aria-label={t.memory}aria-valuemin={0} aria-valuemax={100} aria-valuenow={left} className="h-1.5 overflow-hidden rounded-full bg-muted">
            <div style={{ width: `${left}%` }} className={cn("h-full rounded-full bg-current motion-safe:transition-[width] motion-safe:duration-500", leftTone(left))} />
          </div>
        </div>
      )}
      <div className={row}><dt className="shrink-0 text-xs text-muted-foreground" title={t.costTip}><Mark icon={Coins} />{t.cost}</dt><dd className="tabular-nums" title={t.costTip}>{s.costUsd > 0 ? fmtUsd(s.costUsd) : <span className="text-muted-foreground">{t.unknown}</span>}</dd></div>
      {s.at && <p className="text-xs text-muted-foreground"><Mark icon={Clock} />{t.lastRun(asOf(s.at))}</p>}
    </dl>
  );
}

/** The line's parts: "Opus 5.6", "90% memory left", "this chat $13.76", "as of 14:02" for numbers from the last run, and today's cost of all chats. A part nobody reported is left out. */
export function sessionParts(s: Numbers, now: number): { model: string; left: number | null; rest: string[] } {
  const left = contextLeft(s.usedPct);
  const own = s.costUsd > 0 ? SAY().ownCost(fmtUsd(s.costUsd)) : "";
  const read = (at: number) => asOf(at, now);
  const today = (s.today && todayLine(s.today, now, read)) ?? "";
  const last = (left !== null || own) && s.at ? read(s.at) : "";
  // Today's cost carries its own "as of" when old: the same one is said once.
  return { model: s.model ? modelName(s.model) : "", left, rest: [own, last && today.endsWith(last) ? "" : last, today].filter(Boolean) };
}

/** This chat with its own cost, and what all chats cost today, in one line of the column's head; a click opens this chat's details and the owner's rules it follows. Nothing known, nothing shown. */
export function SessionLine({ chat, session }: { chat?: string; session: SessionData }) {
  const s = useSessionNumbers(chat, session);
  const now = useNow();
  const p = sessionParts(s, now);
  const asOfRun = s.at ? asOf(s.at, now) : "";
  const [open, setOpen] = useState(false);
  if (!p.model && p.left === null && !p.rest.length) return null;
  return (
    <details id="dock-session" className="group/session" onToggle={(e) => { if (e.target === e.currentTarget) setOpen(e.currentTarget.open); }}>
      <summary className={cn("flex min-h-7 cursor-pointer list-none items-center gap-1 rounded text-xs text-muted-foreground tabular-nums hover:text-foreground max-sm:min-h-11 [&::-webkit-details-marker]:hidden", FOCUS)}>
        <span className="sr-only">{SAY().chat}</span>
        <span className="min-w-0">
          {p.model && <><Mark icon={Cpu} />{p.model}</>}
          {p.left !== null && <>{p.model && " · "}<span className={p.left <= 30 ? leftTone(p.left) : undefined}><Mark icon={Brain} />{SAY().left(p.left)}</span></>}
          {p.rest.map((r, i) => <span key={r}>{(i > 0 || p.model || p.left !== null) && " · "}<Mark icon={r === asOfRun ? Clock : Coins} />{r}</span>)}
        </span>
        <ChevronRight aria-hidden className="size-3 shrink-0 group-open/session:rotate-90 motion-safe:transition-transform" />
      </summary>
      <div className={cn("mt-2 flex flex-col gap-3 rounded-lg bg-widget p-3 [--accent:var(--widget-inset-hover)]", WIDGET_INSET)}><SessionBody session={s} /><RulesLine chat={chat} on={open} /></div>
    </details>
  );
}
