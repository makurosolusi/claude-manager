// The sentences Usage and Budget answer with: is today fine, what causes the spend, what is worth doing. Pure.
import type { VerdictLevel } from "../components/verdict.line.tsx";
import type { BudgetState } from "../../host/host.types.ts";
import type { TeamSpendResponse } from "../../server/team.spend.api.ts";
import type { DayModelRow } from "../../server/dashboard.types.ts";
import { words } from "../../lang/lang.ts";
import { botName, managerPersona } from "./bot.persona.ts";
import { isPaused } from "./budget.model.ts";
import { fmtInt, fmtUsd } from "./format.ts";
import { periodLabel, type Range } from "./range.ts";

/** From this share of today's limit on, the verdict warns. */
export const NEAR_LIMIT_RATIO = 0.8;
/** Fewer days over the daily amount than this is not worth a suggestion. */
export const OVER_DAYS_MIN = 3;
/** A helper taking this share of the period's spend is worth a look at its model. */
export const HELPER_SHARE_MIN = 0.15;
/** The name the server lumps agents under in privacy mode (team.spend.api.ts `OTHER_AGENT`). */
const LUMPED = "other";

const SAY = words(
  {
    over: "Today's limit is used up", near: "Close to today's limit", within: "Within today's limit", held: "A spending limit is reached",
    // Today's number and the limits count managers' chats only (`budgetSpend`): each line with that number says so.
    today: (usd: string) => `Today ${usd} on managers' chats`, unread: "Couldn't read today's budget", of: (a: string, b: string) => `${a} of ${b} on managers' chats`,
    pausedAll: "managers are paused until midnight", pausedSome: (usd: string) => `${usd} on managers' chats today · some managers are paused`,
    weekOver: "The weekly limit is used up", pausedWeek: (usd: string) => `${usd} on managers' chats today · all managers are paused by the weekly limit`,
    notPaused: "nothing is paused at a limit", noDaily: "no daily limit is set",
    cause: (who: string, when: string, usd: string, pct: number) => `${who} used the most ${when}: ${usd}, ${pct}%`,
    causeAmong: (who: string, when: string, usd: string, pct: number) => `Of your agents, ${who} used the most ${when}: ${usd}, ${pct}%`,
    inPeriod: (period: string) => `in ${period}`, overall: "overall",
    // The count takes every session, the limit and its notice only managers' chats (`budgetSpend`): both are said.
    days: (n: number, of: number, usd: string) => `${fmtInt(n)} of ${fmtInt(of)} days cost more than ${usd} in total`,
    daysOn: "The limit counts only your managers' chats; the rest are sessions of your own.",
    daysOff: "The daily notice counts only your managers' chats; the rest are sessions of your own.",
    changeLimit: "Change the limit", changeAmount: "Change the amount",
    helper: (who: string, usd: string, pct: number) => `${who} costs the most of your helpers: ${usd}, ${pct}%`,
    helperWhy: "The model a helper runs on sets what its work costs.", chooseModel: "Choose its model",
    leftoverWhy: "They keep running until someone stops them.",
  },
  {
    over: "Batas hari ini sudah habis", near: "Hampir mencapai batas hari ini", within: "Masih di bawah batas hari ini", held: "Sebuah batas biaya sudah tercapai",
    today: (usd) => `Hari ini ${usd} di chat manager`, unread: "Anggaran hari ini tidak bisa dibaca", of: (a, b) => `${a} dari ${b} di chat manager`,
    pausedAll: "manager dijeda sampai tengah malam", pausedSome: (usd) => `${usd} di chat manager hari ini · sebagian manager dijeda`,
    weekOver: "Batas mingguan sudah habis", pausedWeek: (usd) => `${usd} di chat manager hari ini · semua manager dijeda karena batas mingguan`,
    notPaused: "tidak ada yang dijeda karena batas", noDaily: "batas harian tidak dipasang",
    cause: (who, when, usd, pct) => `${who} paling banyak memakai ${when}: ${usd}, ${pct}%`,
    causeAmong: (who, when, usd, pct) => `Di antara agent Anda, ${who} paling banyak memakai ${when}: ${usd}, ${pct}%`,
    inPeriod: (period) => `dalam ${period}`, overall: "sepanjang waktu",
    days: (n, of, usd) => `${fmtInt(n)} dari ${fmtInt(of)} hari biayanya total lebih dari ${usd}`,
    daysOn: "Batas hanya menghitung chat manager Anda; selebihnya sesi Anda sendiri.",
    daysOff: "Pemberitahuan harian hanya menghitung chat manager Anda; selebihnya sesi Anda sendiri.",
    changeLimit: "Ubah batas", changeAmount: "Ubah jumlahnya",
    helper: (who, usd, pct) => `${who} paling mahal di antara helper Anda: ${usd}, ${pct}%`,
    helperWhy: "Model yang dipakai helper menentukan biaya kerjanya.", chooseModel: "Pilih modelnya",
    leftoverWhy: "Proses itu terus berjalan sampai dihentikan.",
  },
);
export const usageSay = () => SAY();

export interface Verdict { level: VerdictLevel; title: string; line: string; /** "+$5 today" would help: it raises the daily limit only. */ canAdd: boolean; /** Only a change of the limits helps. */ toLimits?: true }

/** Today against the limit, first match wins. `enabled` = the switch: off, the daily amount is no limit. */
export function todayVerdict(enabled: boolean, state: BudgetState): Verdict {
  const t = SAY();
  const { spentTodayUsd: spent, limitTodayUsd: limit } = state;
  const today = fmtUsd(spent);
  if (!enabled) return { level: "unknown", title: t.today(today), line: t.notPaused, canAdd: false };
  const of = t.of(today, fmtUsd(limit));
  // Every manager is paused by it, past midnight too, and more money for today changes nothing.
  if (state.weekUsedUp) return { level: "bad", title: t.weekOver, line: t.pausedWeek(today), canAdd: false, toLimits: true };
  if (limit > 0 && spent >= limit) return { level: "bad", title: t.over, line: `${of} · ${t.pausedAll}`, canAdd: true };
  // One manager's own limit holds, while the global ones do not.
  if (isPaused(state.level)) return { level: "bad", title: t.held, line: t.pausedSome(today), canAdd: false };
  if (!(limit > 0)) return { level: "unknown", title: t.today(today), line: t.noDaily, canAdd: false };
  if (spent >= limit * NEAR_LIMIT_RATIO) return { level: "warn", title: t.near, line: of, canAdd: false };
  return { level: "good", title: t.within, line: of, canAdd: false };
}

export interface Spender { agent: string; name: string; manager: boolean; usd: number }

/** Spend per person over all teams, most expensive first. Unnamed and lumped work is nobody's. */
export function spenders(teams: TeamSpendResponse): Spender[] {
  const by = new Map<string, Spender>();
  for (const team of teams.items) {
    for (const a of team.agents) {
      if (a.name === LUMPED) continue;
      const manager = !!a.manager && team.id !== null;
      const name = manager ? managerPersona(team.id!).nickname : botName(a.name);
      const key = `${manager}:${name}`;
      const s = by.get(key) ?? { agent: a.name, name, manager, usd: 0 };
      s.usd += a.cost_usd;
      by.set(key, s);
    }
  }
  return [...by.values()].sort((a, b) => b.usd - a.usd);
}

const pct = (share: number) => Math.round(share * 100);

/** "Max used the most in 30 days: $1,235.71, 26%"; empty without a total. */
export function causeText(teams: TeamSpendResponse | undefined, range: Range): string {
  const all = teams && teams.total_cost > 0 ? spenders(teams) : [];
  const top = all[0];
  if (!top) return "";
  const t = SAY();
  // Sessions under no agent's name may have cost more than anyone named: then the claim holds among agents only.
  const unnamed = teams!.total_cost - all.reduce((sum, s) => sum + s.usd, 0);
  return (unnamed > top.usd ? t.causeAmong : t.cause)(top.name, range === "all" ? t.overall : t.inPeriod(periodLabel(range)), fmtUsd(top.usd), pct(top.usd / teams!.total_cost));
}

/** How many days spent more than `amount`. */
export function daysOver(rows: readonly DayModelRow[], amount: number): number {
  const by = new Map<string, number>();
  for (const r of rows) by.set(r.day, (by.get(r.day) ?? 0) + r.cost_usd);
  return amount > 0 ? [...by.values()].filter((usd) => usd > amount).length : 0;
}

export interface Suggestion { id: "days" | "helper" | "leftovers"; name: string; why: string; action: string; href: string }

export interface SuggestionFacts {
  /** The daily amount and the switch; undefined until the budget is read. */
  budget?: { enabled: boolean; dailyUsd: number };
  rows: readonly DayModelRow[];
  /** Days the chart shows. */
  days: number;
  teams?: TeamSpendResponse;
  /** `leftoverLine` of the Machine answer, and the label of its link. */
  leftover: { line: string; action: string } | null;
  budgetHref: string;
  agentHref: (agent: string) => string;
}

/** At most one of each; empty when there is nothing to do. */
export function suggestions(f: SuggestionFacts): Suggestion[] {
  const t = SAY();
  const out: Suggestion[] = [];
  if (f.budget) {
    const { enabled, dailyUsd } = f.budget;
    const n = daysOver(f.rows, dailyUsd);
    if (n >= OVER_DAYS_MIN) out.push({ id: "days", name: t.days(n, f.days, fmtUsd(dailyUsd)), why: enabled ? t.daysOn : t.daysOff, action: enabled ? t.changeLimit : t.changeAmount, href: f.budgetHref });
  }
  const helper = f.teams && f.teams.total_cost > 0 ? spenders(f.teams).find((s) => !s.manager) : undefined;
  if (helper && helper.usd / f.teams!.total_cost >= HELPER_SHARE_MIN) {
    out.push({ id: "helper", name: t.helper(helper.name, fmtUsd(helper.usd), pct(helper.usd / f.teams!.total_cost)), why: t.helperWhy, action: t.chooseModel, href: f.agentHref(helper.agent) });
  }
  if (f.leftover) out.push({ id: "leftovers", name: f.leftover.line, why: t.leftoverWhy, action: f.leftover.action, href: "#/machine" });
  return out;
}
