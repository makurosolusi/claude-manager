import { useState } from "react";
import { Info, ShieldAlert, ShieldCheck, ShieldQuestion } from "lucide-react";
import type { Card, Debt, VerifyFacts } from "../../board/board.types.ts";
import { words } from "../../lang/lang.ts";
import { CHIP_CLICKABLE } from "@/components/shell.chip.tsx";
import { SidePanel } from "@/components/side.panel.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtInt, fmtRelative, plural } from "@/lib/format.ts";
import { stripTaskId } from "@/lib/task.title.ts";
import { useTasksLink } from "@/lib/tasks.link.ts";

// The closing card's debt in plain words: unverified reports as a sentence plus chips, the owner's questions, the rest as muted info.

/** Machine text an old saved card may still hold: a raw verify label ("[verify r-… · risk low · …]") or a report id. */
const RAW = /\[verify\b|\br-[0-9a-f]{6,}\b/i;
/** What an old card says when it had nothing to report; the web shows the turn summary instead. */
const REPLY_ONLY = /^\s*reply only\s*$/i;

/** The debt and card lines the host writes in English itself, each with the key of its words in SAY().host. Anything else is data. */
const HOST_LINES = [
  [/^no upstream: commits are not pushed anywhere$/, "noUpstream"], [/^(\d+) unpushed commits?$/, "unpushed"], [/^(\d+) unreleased changes?$/, "unreleased"],
  [/^(\d+) TODO\/FIXME added$/, "todo"], [/^(\d+) skipped tests?$/, "skipped"], [/^(.+) was closed on an unverified report$/, "closed"], [/^(\S+) finished a task$/, "finished"],
  [/^(".*") is contradicted by the worker's own run$/, "contradicted"], [/^(".*") has no trace in the worker's own run$/, "untraced"],
] as const;
/** A host line in the owner's language; any other line as it is. */
const hostLine = (line: string): string => {
  for (const [re, key] of HOST_LINES) { const m = re.exec(line); if (m) return SAY().host[key](m[1] ?? "", line); }
  return line;
};
/** English: the host's line already says it. */
const asWritten = (_part: string, line: string) => line;

const SAY = words(
  {
    host: { noUpstream: asWritten, unpushed: asWritten, unreleased: asWritten, todo: asWritten, skipped: asWritten, closed: asWritten, finished: asWritten, contradicted: asWritten, untraced: asWritten },
    fallback: "Unverified helper report", unchecked: "A helper's report has not been checked yet.",
    report: (who: string, model: string) => `${who} report${model}`, unverified: (name: string) => `Unverified: ${name}`, unverifiedOnly: "Unverified",
    risk: (level: "high" | "low", reasons: string) => `${level} risk${reasons}`, verified: (done: number, claims: number) => `${done} of ${plural(claims, "claim")} verified`,
    sentence: (who: string, task: string) => `${who}'s report${task ? ` on ${task}` : ""} has not been checked yet.`,
    helperReport: "helper report", request: (name: string, when: string | null, task: string | null) => `Please verify the ${name}${when ? ` from ${when}` : ""}${task ? ` for ${task}` : ""} now.`,
    verdict: "Verdict", noClaims: "No claims were checked", reportRow: "Report", riskRow: "Risk", level: (level: "high" | "low") => level, taskRow: "Task", issueRow: "Issue", notChecked: "Not checked yet",
    title: "Unverified report", verifyNow: "Verify now", details: "Details",
    next: "next", check: "to check", stuck: "stuck", team: "Waiting for the team",
    notVerified: "Not verified", onYou: "Waiting for you", alsoOpen: "Also open",
  },
  {
    host: {
      noUpstream: () => "belum ada tujuan kirim, jadi commit belum dikirim ke repo mana pun", unpushed: (n) => `${n} commit belum dikirim ke repo`,
      unreleased: (n) => `${n} perubahan belum dirilis`, todo: (n) => `${n} TODO/FIXME ditambahkan`, skipped: (n) => `${n} tes dilewati`,
      closed: (task) => `${task} ditutup dengan laporan yang belum diperiksa`, finished: (who) => `${who} menyelesaikan satu tugas`,
      contradicted: (claim) => `${claim} bertentangan dengan catatan kerja helper itu sendiri`, untraced: (claim) => `${claim} tidak ada jejaknya di catatan kerja helper itu sendiri`,
    },
    fallback: "Laporan helper belum diperiksa", unchecked: "Laporan seorang helper belum diperiksa.",
    report: (who, model) => `laporan ${who}${model}`, unverified: (name) => `Belum diperiksa: ${name}`, unverifiedOnly: "Belum diperiksa",
    risk: (level, reasons) => `risiko ${level === "high" ? "tinggi" : "rendah"}${reasons}`, verified: (done, claims) => `${fmtInt(done)} dari ${fmtInt(claims)} klaim terbukti`,
    sentence: (who, task) => `Laporan ${who}${task ? ` untuk ${task}` : ""} belum diperiksa.`,
    helperReport: "laporan helper", request: (name, when, task) => `Tolong periksa ${name}${when ? ` dari ${when}` : ""}${task ? ` untuk ${task}` : ""} sekarang.`,
    verdict: "Hasil periksa", noClaims: "Tidak ada klaim yang diperiksa", reportRow: "Laporan", riskRow: "Risiko", level: (level) => (level === "high" ? "tinggi" : "rendah"), taskRow: "Tugas", issueRow: "Masalah", notChecked: "Belum diperiksa",
    title: "Laporan belum diperiksa", verifyNow: "Periksa sekarang", details: "Rincian",
    next: "berikutnya", check: "perlu dicek", stuck: "macet", team: "Menunggu tim",
    notVerified: "Belum diperiksa", onYou: "Menunggu Anda", alsoOpen: "Juga masih terbuka",
  },
);

const REPORT_ID = /\s*\br-[0-9a-f]{6,}\b/gi;

/** A Done or Next line for the owner: task and report ids stripped, "Reply only" dropped (null). */
export function humanLine(text: string): string | null {
  if (REPLY_ONLY.test(text)) return null;
  const line = stripTaskId(text).replace(REPORT_ID, "").replace(/\s+/g, " ").trim();
  return line ? hostLine(line) : null;
}

/** A debt line for the owner: raw verify text becomes "Unverified worker report", else as a card line. */
export const debtLine = (text: string): string | null => (RAW.test(text) ? SAY().fallback : humanLine(text));

const cap = (s: string) => (s ? `${s[0]!.toUpperCase()}${s.slice(1)}` : s);
const reportName = (f: VerifyFacts) => SAY().report(f.who, f.model ? ` (${f.model})` : "");
const reasonsOf = (f: VerifyFacts) => (f.reasons.length ? `: ${f.reasons.join(", ")}` : "");

/** The chips of an unverified report: who (amber, the only amber on the card), its risk, and how many claims held. */
export function verifyChips(f: VerifyFacts): { label: string; amber: boolean }[] {
  const t = SAY();
  return [
    { label: t.unverified(reportName(f)), amber: true },
    { label: t.risk(f.risk, reasonsOf(f)), amber: false },
    ...(f.claims > 0 ? [{ label: t.verified(f.verified, f.claims), amber: false }] : []),
  ];
}

/** One per chip of `verifyChips`, in its order. */
const CHIP_ICON = [ShieldQuestion, ShieldAlert, ShieldCheck];

/** The sentence of an unverified debt: from its facts, else its own text (never raw). */
export function verifySentence(d: Debt): string {
  const f = d.verify;
  if (!f) return RAW.test(d.text) ? SAY().unchecked : debtLine(d.text) ?? SAY().fallback;
  return SAY().sentence(cap(f.who), f.task ? stripTaskId(f.task) : "");
}

/** The composer text "Verify now" fills in: a plain request to the manager, no ids; `at` = when the card was made (the report's turn). */
export function verifyRequest(d: Debt, at: string | undefined, now: number): string {
  const f = d.verify;
  const when = fmtRelative(at, now);
  const name = f ? reportName(f) : SAY().helperReport;
  return SAY().request(name, when === "—" ? null : when, f?.task ? stripTaskId(f.task) : null);
}

const ACTION = cn("inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs motion-safe:transition-colors max-sm:h-11", CHIP_CLICKABLE);

/** The Details drawer of one unverified report: verdict, risk reasons, task and the first issue. Never ids. */
function VerifyDetails({ debt, open, onClose }: { debt: Debt; open: boolean; onClose: () => void }) {
  const f = debt.verify;
  const t = SAY();
  const rows: [string, string][] = f
    ? [
      [t.verdict, f.claims ? t.verified(f.verified, f.claims) : t.noClaims],
      [t.reportRow, cap(reportName(f))],
      [t.riskRow, `${cap(t.level(f.risk))}${reasonsOf(f)}`],
      ...(f.task ? [[t.taskRow, stripTaskId(f.task)] as [string, string]] : []),
      ...(f.issue ? [[t.issueRow, hostLine(f.issue)] as [string, string]] : []),
    ]
    : [[t.verdict, t.notChecked]];
  return (
    <SidePanel open={open} title={t.title} description={verifySentence(debt)} onClose={onClose}>
      <dl className="flex flex-col gap-3 overflow-y-auto px-4 py-4 sm:px-6">
        {rows.map(([k, v]) => <div key={k} className="flex flex-col gap-1"><dt className="text-xs text-muted-foreground">{k}</dt><dd className="text-sm">{v}</dd></div>)}
      </dl>
    </SidePanel>
  );
}

/** One unverified report: the sentence, its chips, "Verify now" (fills the composer) and "Details". */
export function VerifyDebt({ debt, at, onAsk }: { debt: Debt; /** When the card was made; absent = no time in the request. */ at?: string; onAsk?: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  // Without facts the sentence carries the text, so the chip only marks it (never the same words twice).
  const t = SAY();
  const chips = debt.verify ? verifyChips(debt.verify) : [{ label: RAW.test(debt.text) ? t.fallback : t.unverifiedOnly, amber: true }];
  return (
    <li className="flex flex-col gap-2">
      <p className="text-sm">{verifySentence(debt)}</p>
      <div className="flex flex-wrap items-center gap-1">
        {chips.map((c, i) => <ToneBadge key={c.label} icon={CHIP_ICON[i]!} tone={c.amber ? "warning" : "neutral"}className={c.amber ? undefined : "text-muted-foreground"}>{c.label}</ToneBadge>)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {onAsk && <button type="button" onClick={() => onAsk(verifyRequest(debt, at, Date.now()))} className={ACTION}><ShieldCheck aria-hidden className="size-3.5" />{t.verifyNow}</button>}
        <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)} className={ACTION}><Info aria-hidden className="size-3.5" />{t.details}</button>
      </div>
      <VerifyDetails debt={debt} open={open} onClose={() => setOpen(false)} />
    </li>
  );
}

/** One debt as its own list item (the board's Debt list): an unverified report as sentence, chips and actions; anything else as a plain line. */
export function DebtLine({ debt, at, onAsk }: { debt: Debt; at?: string; onAsk?: (text: string) => void }) {
  if (debt.kind === "unverified") return <VerifyDebt debt={debt} at={at} onAsk={onAsk} />;
  return <li className="text-sm">{debtLine(debt.text.replace(/^waits on you:\s*/i, ""))}</li>;
}

type OpenBy = NonNullable<Card["openBy"]>;
const OPEN_PARTS = ["next", "check", "stuck"] as const satisfies readonly (keyof OpenBy)[];
/** How many tasks wait for the team; 0 on a card of an older host. */
export const waitingForTeam = (card: Pick<Card, "openBy">): number => (card.openBy ? OPEN_PARTS.reduce((n, k) => n + card.openBy![k].length, 0) : 0);

/** What "21 waiting for the team" is made of: "7 next", "12 to check", "2 stuck", each opening its tasks. */
export function OpenParts({ openBy }: { openBy: OpenBy }) {
  const [open, setOpen] = useState<keyof OpenBy | null>(null);
  const link = useTasksLink();
  const parts = OPEN_PARTS.filter((k) => openBy[k].length > 0);
  const t = SAY();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div role="group" aria-label={t.team} className="flex flex-wrap gap-1.5">
        {parts.map((k) => <button key={k} type="button" aria-expanded={open === k} onClick={() => setOpen(open === k ? null : k)} className={cn(ACTION, open === k && "bg-accent")}>{openBy[k].length} {t[k]}</button>)}
      </div>
      {open && (
        <ul className="flex max-h-60 min-w-0 flex-col overflow-y-auto text-sm">
          {openBy[open].map((s) => <li key={s.id} className="min-w-0"><a href={link({ task: s.id })} className="block rounded-sm py-0.5 [overflow-wrap:anywhere] hover:underline focus-ring max-sm:py-3">{stripTaskId(s.text)}</a></li>)}
        </ul>
      )}
    </div>
  );
}

const Label = ({ children }: { children: string }) => <dt className="text-xs text-muted-foreground">{children}</dt>;

/** The card's debt: unverified reports, then what waits on the owner (questions only), then everything else as muted info. */
export function DebtBlock({ debt, at, onAsk }: { debt: readonly Debt[]; at: string; onAsk?: (text: string) => void }) {
  const unverified = debt.filter((d) => d.kind === "unverified");
  const questions = debt.filter((d) => d.kind === "question");
  const info = debt.filter((d) => d.kind !== "unverified" && d.kind !== "question").map((d) => debtLine(d.text)).filter((t): t is string => !!t);
  const t = SAY();
  return (
    <>
      {unverified.length > 0 && <div className="flex flex-col gap-1"><Label>{t.notVerified}</Label><dd><ul className="flex flex-col gap-3">{unverified.map((d, i) => <VerifyDebt key={i} debt={d} at={at} onAsk={onAsk} />)}</ul></dd></div>}
      {questions.length > 0 && (
        <div className="flex flex-col gap-1"><Label>{t.onYou}</Label>
          <dd><ul className="flex flex-col gap-1 text-sm">{questions.map((d, i) => <DebtLine key={i} debt={d} at={at} />)}</ul></dd>
        </div>
      )}
      {info.length > 0 && <div className="flex flex-col gap-1"><Label>{t.alsoOpen}</Label><dd className="text-xs text-muted-foreground">{info.join(" · ")}</dd></div>}
    </>
  );
}
