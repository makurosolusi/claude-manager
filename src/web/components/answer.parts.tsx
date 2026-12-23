import { Fragment, type ReactNode } from "react";
import { ChevronRight, CircleStop, ClipboardCheck, Eye, Flag, ShieldAlert } from "lucide-react";
import type { EvidencePart } from "@/lib/answer.evidence.ts";
import { stopWords } from "@/lib/answer.facts.ts";
import { words } from "../../lang/lang.ts";

// The small lines around an answer: its result above, one thing to look at and what else there is below. Each stays away when
// there is nothing to say.

const SUMMARY = "flex min-h-7 w-fit max-w-full cursor-pointer list-none items-center gap-1.5 rounded-sm text-xs text-muted-foreground outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11 [&::-webkit-details-marker]:hidden";

const SAY = words(
  { result: "Result", look: "Look at this one:", evidence: "Evidence", backed: "Backed by:", done: "Done without asking" },
  { result: "Hasil", look: "Perlu dilihat:", evidence: "Bukti", backed: "Didukung oleh:", done: "Dilakukan tanpa bertanya" },
);

/** One quiet line that a click opens; side by side while closed, the full width once open. */
export function FoldLine({ label, line, children, className = "" }: { label: string; line: ReactNode; children: ReactNode; className?: string }) {
  return (
    <details aria-label={label} className={`group/fold min-w-0 open:w-full ${className}`}>
      <summary className={SUMMARY}>{line}<ChevronRight aria-hidden className="size-3.5 shrink-0 group-open/fold:rotate-90 motion-safe:transition-transform" /></summary>
      <div className="pt-1">{children}</div>
    </details>
  );
}

/** Above a long answer: how it ended and what waits. */
export const ResultLine = ({ text }: { text: string }) => (
  <p aria-label={SAY().result}className="flex items-center gap-1.5 text-sm font-medium text-foreground"><Flag aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{text}</p>
);

/** Under a risky answer: the one reason to look at it. */
export const LookLine = ({ reason }: { reason: string }) => (
  <p className="flex items-center gap-1.5 text-sm text-tone-warning-fg"><Eye aria-hidden className="size-3.5 shrink-0" /><span className="font-medium">{SAY().look} </span><span>{reason}</span></p>
);

/** Under an answer that says it is done: what backs it. Nothing recorded, nothing said. */
export const EvidenceLine = ({ parts }: { parts: readonly EvidencePart[] }) => (
  <p aria-label={SAY().evidence}className="flex items-start gap-1.5 text-xs text-muted-foreground"><ClipboardCheck aria-hidden className="mt-px size-3.5 shrink-0" />
    <span className="min-w-0 [overflow-wrap:anywhere]">{SAY().backed} {parts.map((p, i) => (
      <Fragment key={i}>{i > 0 && " · "}{p.href ? <a href={p.href} target="_blank" rel="noreferrer" className="rounded-sm underline underline-offset-2 hover:text-foreground focus-ring max-sm:leading-[2.75rem]">{p.text}</a> : p.text}</Fragment>
    ))}</span>
  </p>
);

/** What an answer did for good without asking; a click opens the commands behind it. */
export const RiskFold = ({ text, list }: { text: string; list: readonly string[] }) => (
  <FoldLine label={SAY().done}line={<><ShieldAlert aria-hidden className="size-3.5 shrink-0" /><span className="min-w-0 [overflow-wrap:anywhere]">{text}</span></>}>
    <ul className="flex flex-col gap-1">{list.map((c, i) => <li key={i} className="font-mono text-xs whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">{c}</li>)}</ul>
  </FoldLine>
);

/** Where an answer was stopped, in place of Claude Code's own row. */
export const StoppedLine = ({ by }: { by?: string }) => (
  <p className="flex items-center gap-1.5 text-sm text-muted-foreground"><CircleStop aria-hidden className="size-3.5 shrink-0" />{stopWords(by)}</p>
);
