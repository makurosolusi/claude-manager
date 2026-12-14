import { useState } from "react";
import { Info, ShieldCheck } from "lucide-react";
import type { Debt, VerifyFacts } from "../../board/board.types.ts";
import { CHIP_CLICKABLE } from "@/components/shell.chip.tsx";
import { SidePanel } from "@/components/side.panel.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { cn } from "@/lib/cn.ts";
import { plural } from "@/lib/format.ts";
import { stripTaskId } from "@/lib/task.title.ts";

// The closing card's debt in plain words: unverified reports as a sentence plus chips, the owner's questions, the rest as muted info.

/** Machine text an old saved card may still hold: a raw verify label ("[verify r-… · risk low · …]") or a report id. */
const RAW = /\[verify\b|\br-[0-9a-f]{6,}\b/i;
/** What an old card says when it had nothing to report; the web shows the turn summary instead. */
const REPLY_ONLY = /^\s*reply only\s*$/i;
const UNVERIFIED_FALLBACK = "Unverified worker report";

/** One card line for the owner: ids stripped, raw verify text replaced, "Reply only" dropped (null). */
export function humanLine(text: string): string | null {
  if (REPLY_ONLY.test(text)) return null;
  if (RAW.test(text)) return UNVERIFIED_FALLBACK;
  return stripTaskId(text);
}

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
  if (!f) return humanLine(d.text) ?? UNVERIFIED_FALLBACK;
  return `${cap(f.who)}'s report${f.task ? ` on ${stripTaskId(f.task)}` : ""} has not been checked yet.`;
}

/** The composer text "Verify now" fills in: a plain request to the manager; the ref is there because the manager needs it. */
export function verifyRequest(d: Debt): string {
  const ref = d.ref ? ` ${d.ref}` : "";
  if (d.ref?.startsWith("T-")) return `Please verify task${ref} now and tell me whether its work holds up.`;
  const who = d.verify ? `${d.verify.who} ` : "worker ";
  return `Please verify the ${who}report${ref} now and tell me which of its claims hold.`;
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
export function VerifyDebt({ debt, onAsk }: { debt: Debt; onAsk?: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const chips = debt.verify ? verifyChips(debt.verify) : [{ label: UNVERIFIED_FALLBACK, amber: true }];
  return (
    <li className="flex flex-col gap-2">
      <p className="text-sm">{verifySentence(debt)}</p>
      <div className="flex flex-wrap items-center gap-1">
        {chips.map((c) => <ToneBadge key={c.label} tone={c.amber ? "warning" : "neutral"} className={c.amber ? undefined : "text-muted-foreground"}>{c.label}</ToneBadge>)}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {onAsk && <button type="button" onClick={() => onAsk(verifyRequest(debt))} className={ACTION}><ShieldCheck aria-hidden className="size-3.5" />Verify now</button>}
        <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)} className={ACTION}><Info aria-hidden className="size-3.5" />Details</button>
      </div>
      <VerifyDetails debt={debt} open={open} onClose={() => setOpen(false)} />
    </li>
  );
}

const Label = ({ children }: { children: string }) => <dt className="text-xs text-muted-foreground">{children}</dt>;

/** The card's debt: unverified reports, then what waits on the owner (questions only), then everything else as muted info. */
export function DebtBlock({ debt, onAsk }: { debt: readonly Debt[]; onAsk?: (text: string) => void }) {
  const unverified = debt.filter((d) => d.kind === "unverified");
  const questions = debt.filter((d) => d.kind === "question");
  const info = debt.filter((d) => d.kind !== "unverified" && d.kind !== "question").map((d) => humanLine(d.text)).filter((t): t is string => !!t);
  return (
    <>
      {unverified.length > 0 && <div className="flex flex-col gap-1"><Label>Not verified</Label><dd><ul className="flex flex-col gap-3">{unverified.map((d, i) => <VerifyDebt key={i} debt={d} onAsk={onAsk} />)}</ul></dd></div>}
      {questions.length > 0 && (
        <div className="flex flex-col gap-1"><Label>Waiting on you</Label>
          <dd><ul className="flex flex-col gap-1 text-sm">{questions.map((d, i) => <li key={i}>{humanLine(d.text.replace(/^waits on you:\s*/i, ""))}</li>)}</ul></dd>
        </div>
      )}
      {info.length > 0 && <div className="flex flex-col gap-1"><Label>Also open</Label><dd className="text-xs text-muted-foreground">{info.join(" · ")}</dd></div>}
    </>
  );
}
