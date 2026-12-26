import { Fragment, type ReactNode } from "react";
import { ChevronRight, CircleStop, ClipboardCheck, Eye, FileText, Flag, NotebookPen, ShieldAlert } from "lucide-react";
import type { Topic } from "../../board/board.types.ts";
import { TOPIC_COLOR, TopicTag, topicAbout } from "@/components/topic.tag.tsx";
import { Stamp } from "@/components/stamp.tsx";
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
  { result: "Result", look: "Look at this one:", evidence: "Evidence", backed: "Backed by:", done: "Done without asking", note: "Working note", report: "Report" },
  { result: "Hasil", look: "Perlu dilihat:", evidence: "Bukti", backed: "Didukung oleh:", done: "Dilakukan tanpa bertanya", note: "Catatan kerja", report: "Laporan" },
);

/** The small name over a note or a report; not part of what he selects and copies. */
const VOICE_LABEL = "flex items-center gap-1.5 text-xs font-medium text-muted-foreground select-none";

/** The calm line where the notes go on about another task. */
const TopicDivider = ({ topic, hidePaths }: { topic: Topic; hidePaths: boolean | undefined }) => (
  <div data-topic={topic.id} className="flex min-w-0 items-center gap-3 pt-1 text-xs text-muted-foreground select-none">
    <TopicTag topic={topic} hidePaths={hidePaths} />
    <span aria-hidden className="h-px min-w-4 flex-1 bg-border" />
  </div>
);

/** The Reply button of one part, given its task and its text. */
export type ReplyPart = (topic: Topic, text: string) => ReactNode;

/** Room under a part for its Reply button, always there: with a mouse the button shows up in it and moves nothing. */
const REPLY_ROOM = "[@media(hover:hover)]:pb-6";

/** The Reply button at the end of a report section's heading: negative margins keep the row as high as its text (44 px on touch, 24 with a mouse). */
const REPLY_IN_HEADING = "-my-3 flex flex-none *:my-0! [@media(hover:hover)]:-my-0.5";

/** The "Working note" label of the turn's first note, with its clock time. */
const NoteLead = ({ at }: { at: string | null | undefined }) => (
  <p className={VOICE_LABEL}><NotebookPen aria-hidden className="size-3.5 shrink-0" />{SAY().note}<Stamp at={at} clockOnly /></p>
);

/** A note or plain text cut by task: a divider with the name where it changes, then only the bar in the task's colour. */
function TopicNotes({ voice, parts, hidePaths, reply, at }: { voice: Voice; parts: readonly TopicPart[]; hidePaths: boolean | undefined; reply: ReplyPart | undefined; at: string | null | undefined }) {
  const note = voice !== "plain";
  return parts.map(({ topic, text, named }, i) => (
    <Fragment key={i}>
      {topic && named && <TopicDivider topic={topic} hidePaths={hidePaths} />}
      <div {...(note && { "data-voice": "note" })} data-note-topic={topic?.id} className={cn("flex min-w-0 gap-2.5", topic && reply && REPLY_ROOM)}>
        {(topic || note) && <span aria-hidden className={cn("w-0.5 shrink-0 self-stretch rounded-full", topic ? TOPIC_COLOR[topic.hue] : "bg-border")} />}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {topic && !named && <span className="sr-only select-none">{topicAbout(topic, hidePaths)}</span>}
          {note && (voice === "lead" && i === 0 ? <NoteLead at={at} /> : <span className="sr-only select-none">{SAY().note}</span>)}
          <Prose text={text} quiet={note} />
          {topic && reply?.(topic, text)}
        </div>
      </div>
    </Fragment>
  ));
}

/** One text of an answer: a quiet note between work steps, the report that closes the work, or plain prose. `parts`: the same text cut by task; `reply` ends each of a task's. */
export function VoicedText({ voice = "plain", text, parts, hidePaths, reply, at }: { voice?: Voice; text: string; parts?: readonly TopicPart[]; hidePaths?: boolean; reply?: ReplyPart; at?: string | null }) {
  const tasks = parts?.some((p) => p.topic) ? parts : undefined;
  if (tasks && voice !== "report") return <TopicNotes voice={voice} parts={tasks} hidePaths={hidePaths} reply={reply} at={at} />;
  if (voice === "plain") return <Prose text={text} />;
  if (voice === "report") {
    return (
      // `border-input` is the token that passes 3:1 on the page: where the report begins and ends is seen at a glance.
      <div data-voice="report" className="my-2 min-w-0 rounded-xl border border-input bg-muted/60">
        <p className="flex items-center gap-2 border-b px-4 py-2 text-sm font-medium whitespace-nowrap text-foreground select-none"><FileText aria-hidden className="size-4 shrink-0" />{SAY().report}<Stamp at={at} className="ml-auto min-w-0 truncate pl-2" /></p>
        {tasks ? tasks.map(({ topic, text: part }, i) => (
          <section key={i} data-topic={topic?.id} className="flex min-w-0 flex-col gap-2 border-t px-4 py-3 first-of-type:border-t-0">
            {topic && (
              <div className="flex min-w-0 items-center gap-2">
                <TopicTag topic={topic} hidePaths={hidePaths} className="flex-1 text-sm font-medium" />
                {part && reply && <span className={REPLY_IN_HEADING}>{reply(topic, part)}</span>}
              </div>
            )}
            {part && <Prose text={part} />}
          </section>
        )) : <div className="px-4 py-3"><Prose text={text} /></div>}
      </div>
    );
  }
  return (
    <div data-voice="note" className="flex min-w-0 flex-col gap-1 border-l-2 pl-3">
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
