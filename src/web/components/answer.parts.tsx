import { Fragment, type ReactNode } from "react";
import { ChevronRight, CircleStop, ClipboardCheck, Eye, FileText, Flag, NotebookPen, ShieldAlert } from "lucide-react";
import type { Topic } from "../../board/board.types.ts";
import { REPORT_HEADINGS, ReportBlocks } from "@/components/report.blocks.tsx";
import { Stamp } from "@/components/stamp.tsx";
import { TopicLine } from "@/components/topic.line.tsx";
import { Prose } from "@/components/workspace.message.tsx";
import type { TopicPart } from "@/lib/answer.topic.ts";
import { cn } from "@/lib/cn.ts";
import type { EvidencePart } from "@/lib/answer.evidence.ts";
import { stopWords } from "@/lib/answer.facts.ts";
import type { Voice } from "@/lib/answer.voice.ts";
import { words } from "../../lang/lang.ts";

// The small lines around an answer: its result above, one thing to look at and what else there is below. Each stays away when
// there is nothing to say.

const SUMMARY = "flex min-h-7 w-fit max-w-full cursor-pointer list-none items-center gap-1.5 rounded-sm text-xs text-muted-foreground outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11 [&::-webkit-details-marker]:hidden";

const SAY = words(
  { result: "Result", look: "Look at this one:", evidence: "Evidence", backed: "Backed by:", done: "Done without asking", note: "Working note", report: "Report", reportOf: (n: number) => `Report · ${n} requests` },
  { result: "Hasil", look: "Perlu dilihat:", evidence: "Bukti", backed: "Didukung oleh:", done: "Dilakukan tanpa bertanya", note: "Catatan kerja", report: "Laporan", reportOf: (n) => `Laporan · ${n} permintaan` },
);

/** The small name over a note or a report; not part of what he selects and copies. */
const VOICE_LABEL = "flex items-center gap-1.5 text-xs font-medium text-muted-foreground select-none";

/** The Reply button of one part, given its task and its text. */
export type ReplyPart = (topic: Topic, text: string) => ReactNode;

/** Room under a part for its Reply button, always there: with a mouse the button shows up in it and moves nothing. */
const REPLY_ROOM = "[@media(hover:hover)]:pb-6";

/** The "Working note" label of the turn's first note, with its clock time. */
const NoteLead = ({ at }: { at: string | null | undefined }) => (
  <p className={VOICE_LABEL}><NotebookPen aria-hidden className="size-3.5 shrink-0" />{SAY().note}<Stamp at={at} clockOnly /></p>
);

/** A note sits on its own quiet ground: apart from prose (none) and from the report (lighter, with a header). */
const NOTE_GROUND = "rounded-lg bg-foreground/[0.04] px-3 py-2";

/** A note or plain text cut by task, each piece under its own topic line; a note's line also holds its clock time. */
function TopicNotes({ voice, parts, hidePaths, reply, at }: { voice: Voice; parts: readonly TopicPart[]; hidePaths: boolean | undefined; reply: ReplyPart | undefined; at: string | null | undefined }) {
  const note = voice !== "plain";
  return parts.map((part, i) => {
    const { topic, text } = part;
    const right = !note ? undefined : voice === "lead" && i === 0 ? <NoteLead at={at} /> : <><span className="sr-only">{SAY().note}</span><Stamp at={at} clockOnly /></>;
    return (
      <div key={i} {...(note && { "data-voice": "note" })} data-note-topic={topic?.id} className={cn("flex min-w-0 flex-col gap-1", note && NOTE_GROUND, topic && reply && REPLY_ROOM)}>
        <TopicLine about={part} hidePaths={hidePaths} right={right} />
        <Prose text={text} quiet={note} />
        {topic && reply?.(topic, text)}
      </div>
    );
  });
}

/** One text of an answer: a quiet note between work steps, the report that closes the work, or plain prose. `parts`: the same text cut by task; `reply` ends each of a task's, `headReply` stands on each block of a report. */
export function VoicedText({ voice = "plain", text, parts, hidePaths, reply, headReply, at, newest }: { voice?: Voice; text: string; parts?: readonly TopicPart[]; hidePaths?: boolean; reply?: ReplyPart; headReply?: ReplyPart; at?: string | null; newest?: readonly number[] }) {
  if (parts?.length && voice !== "report") return <TopicNotes voice={voice} parts={parts} hidePaths={hidePaths} reply={reply} at={at} />;
  if (voice === "plain") return <Prose text={text} />;
  if (voice === "report") {
    const tasks = parts?.some((p) => p.topic) ? parts : undefined;
    const requests = new Set(tasks?.flatMap((p) => (p.topic ? [p.topic.id] : []))).size;
    return (
      // No frame (T-1800): the report is a step off the page, its header one step further.
      <div data-voice="report" className="my-2 min-w-0 rounded-xl bg-card">
        <p className="flex items-center gap-2 rounded-t-xl bg-surface-hover px-4 py-2 text-sm font-medium whitespace-nowrap text-foreground select-none"><FileText aria-hidden className="size-4 shrink-0" />{requests > 1 ? SAY().reportOf(requests) : SAY().report}<Stamp at={at} className="ml-auto min-w-0 truncate pl-2" /></p>
        {/* About no request: the head says which message of his it answers, or that its request is not named. */}
        {!tasks && parts?.[0] && <TopicLine about={parts[0]} hidePaths={hidePaths} className="bg-surface-hover px-4 pb-2" />}
        {tasks ? <ReportBlocks parts={tasks} hidePaths={hidePaths} reply={headReply} newest={newest} /> :<div className={cn("px-4 py-3", REPORT_HEADINGS)}><Prose text={text} /></div>}
      </div>
    );
  }
  return (
    <div data-voice="note" className={cn("flex min-w-0 flex-col gap-1", NOTE_GROUND)}>
      {voice === "lead" ? <NoteLead at={at} /> : <span className="sr-only select-none">{SAY().note}</span>}
      <Prose text={text} quiet />
    </div>
  );
}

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
