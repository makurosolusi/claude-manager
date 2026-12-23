import { useState } from "react";
import { Info, ShieldCheck } from "lucide-react";
import type { Card, Debt, VerifyFacts } from "../../board/board.types.ts";
import { CHIP_CLICKABLE } from "@/components/shell.chip.tsx";
import { SidePanel } from "@/components/side.panel.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { cn } from "@/lib/cn.ts";
import { fmtRelative, plural } from "@/lib/format.ts";
import { stripTaskId } from "@/lib/task.title.ts";
import { useTasksLink } from "@/lib/tasks.link.ts";

// The closing card's debt in plain words: unverified reports as a sentence plus chips, the owner's questions, the rest as muted info.

/** Machine text an old saved card may still hold: a raw verify label ("[verify r-… · risk low · …]") or a report id. */
const RAW = /\[verify\b|\br-[0-9a-f]{6,}\b/i;
/** What an old card says when it had nothing to report; the web shows the turn summary instead. */
const REPLY_ONLY = /^\s*reply only\s*$/i;
const UNVERIFIED_FALLBACK = "Unverified worker report";

const REPORT_ID = /\s*\br-[0-9a-f]{6,}\b/gi;

/** A Done or Next line for the owner: task and report ids stripped, "Reply only" dropped (null). */
export function humanLine(text: string): string | null {
  if (REPLY_ONLY.test(text)) return null;
  return stripTaskId(text).replace(REPORT_ID, "").replace(/\s+/g, " ").trim() || null;
}

/** A debt line for the owner: raw verify text becomes "Unverified worker report", else as a card line. */
export const debtLine = (text: string): string | null => (RAW.test(text) ? UNVERIFIED_FALLBACK : humanLine(text));

const cap = (s: string) => (s ? `${s[0]!.toUpperCase()}${s.slice(1)}` : s);
const reportName = (f: VerifyFacts) => `${f.who} report${f.model ? ` (${f.model})` : ""}`;

/** The chips of an unverified report: who (amber, the only amber on the card), its risk, and how many claims held. */
export function verifyChips(f: VerifyFacts): { label: string; amber: boolean }[] {
  const risk = `${f.risk} risk${f.reasons.length ? `: ${f.reasons.join(", ")}` : ""}`;
  return [
    { label: `Unverified: ${reportName(f)}`, amber: true },
    { label: risk, amber: false },
    ...(f.claims > 0 ? [{ label: `${f.verified} of ${plural(f.claims, "claim")} verified`, amber: false }] : []),
  ];
}

/** The sentence of an unverified debt: from its facts, else its own text (never raw). */
export function verifySentence(d: Debt): string {
  const f = d.verify;
  if (!f) return RAW.test(d.text) ? "A worker's report has not been checked yet." : debtLine(d.text) ?? UNVERIFIED_FALLBACK;
  return `${cap(f.who)}'s report${f.task ? ` on ${stripTaskId(f.task)}` : ""} has not been checked yet.`;
}

/** The composer text "Verify now" fills in: a plain request to the manager, no ids; `at` = when the card was made (the report's turn). */
export function verifyRequest(d: Debt, at: string | undefined, now: number): string {
  const f = d.verify;
  const when = fmtRelative(at, now);
  const name = f ? `${f.who} report${f.model ? ` (${f.model})` : ""}` : "worker report";
  const task = f?.task ? ` for ${stripTaskId(f.task)}` : "";
  return `Please verify the ${name}${when === "—" ? "" : ` from ${when}`}${task} now.`;
}

const ACTION = cn("inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs motion-safe:transition-colors max-sm:h-11", CHIP_CLICKABLE);

/** The Details drawer of one unverified report: verdict, risk reasons, task and the first issue. Never ids. */
function VerifyDetails({ debt, open, onClose }: { debt: Debt; open: boolean; onClose: () => void }) {
  const f = debt.verify;
  const rows: [string, string][] = f
    ? [
      ["Verdict", f.claims ? `${f.verified} of ${plural(f.claims, "claim")} verified` : "No claims were checked"],
      ["Report", cap(reportName(f))],
      ["Risk", `${cap(f.risk)}${f.reasons.length ? `: ${f.reasons.join(", ")}` : ""}`],
      ...(f.task ? [["Task", stripTaskId(f.task)] as [string, string]] : []),
      ...(f.issue ? [["Issue", f.issue] as [string, string]] : []),
    ]
    : [["Verdict", "Not checked yet"]];
  return (
    <SidePanel open={open} title="Unverified report" description={verifySentence(debt)} onClose={onClose}>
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
  const chips = debt.verify ? verifyChips(debt.verify) : [{ label: RAW.test(debt.text) ? UNVERIFIED_FALLBACK : "Unverified", amber: true }];
  return (
    <li className="flex flex-col gap-2">
      <p className="text-sm">{verifySentence(debt)}</p>
      <div className="flex flex-wrap items-center gap-1">
        {chips.map((c) => <ToneBadge key={c.label} tone={c.amber ? "warning" : "neutral"} className={c.amber ? undefined : "text-muted-foreground"}>{c.label}</ToneBadge>)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {onAsk && <button type="button" onClick={() => onAsk(verifyRequest(debt, at, Date.now()))} className={ACTION}><ShieldCheck aria-hidden className="size-3.5" />Verify now</button>}
        <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)} className={ACTION}><Info aria-hidden className="size-3.5" />Details</button>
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
const OPEN_PARTS = [["next", "next"], ["check", "to check"], ["stuck", "stuck"]] as const satisfies readonly (readonly [keyof OpenBy, string])[];
/** How many tasks wait for the team; 0 on a card of an older host. */
export const waitingForTeam = (card: Pick<Card, "openBy">): number => (card.openBy ? OPEN_PARTS.reduce((n, [k]) => n + card.openBy![k].length, 0) : 0);

/** What "21 waiting for the team" is made of: "7 next", "12 to check", "2 stuck", each opening its tasks. */
export function OpenParts({ openBy }: { openBy: OpenBy }) {
  const [open, setOpen] = useState<keyof OpenBy | null>(null);
  const link = useTasksLink();
  const parts = OPEN_PARTS.filter(([k]) => openBy[k].length > 0);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div role="group" aria-label="Waiting for the team" className="flex flex-wrap gap-1.5">
        {parts.map(([k, word]) => <button key={k} type="button" aria-expanded={open === k} onClick={() => setOpen(open === k ? null : k)} className={cn(ACTION, open === k && "bg-accent")}>{openBy[k].length} {word}</button>)}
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
  return (
    <>
      {unverified.length > 0 && <div className="flex flex-col gap-1"><Label>Not verified</Label><dd><ul className="flex flex-col gap-3">{unverified.map((d, i) => <VerifyDebt key={i} debt={d} at={at} onAsk={onAsk} />)}</ul></dd></div>}
      {questions.length > 0 && (
        <div className="flex flex-col gap-1"><Label>Waiting on you</Label>
          <dd><ul className="flex flex-col gap-1 text-sm">{questions.map((d, i) => <DebtLine key={i} debt={d} at={at} />)}</ul></dd>
        </div>
      )}
      {info.length > 0 && <div className="flex flex-col gap-1"><Label>Also open</Label><dd className="text-xs text-muted-foreground">{info.join(" · ")}</dd></div>}
    </>
  );
}
