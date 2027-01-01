import type { ComponentProps } from "react";
import type { Card } from "../../board/board.types.ts";
import { AnsweredLine } from "@/components/approval.parts.tsx";
import { EvidenceLine, LookLine, ResultLine, RiskFold, VoicedText, type ReplyPart } from "@/components/answer.parts.tsx";
import { PictureContext } from "@/components/chat.picture.mark.tsx";
import { Stamp } from "@/components/stamp.tsx";
import { ToolGroup } from "@/components/chat.tool.group.tsx";
import type { WorkerGroup } from "@/components/manager.session.model.tsx";
import { WorkCard } from "@/components/work.card.tsx";
import type { Crew } from "@/components/workspace.chat.tsx";
import { DelegatedCards } from "@/components/workspace.delegation.tsx";
import { ThoughtRow } from "@/components/workspace.message.tsx";
import { PlanCard } from "@/components/workspace.plan.tsx";
import { words } from "../../lang/lang.ts";
import { TeamRecap } from "@/components/team.recap.tsx";
import { ReplyFooter } from "@/components/workspace.reply.tsx";
import { SpeakerLine } from "@/components/workspace.speaker.tsx";
import type { EvidencePart } from "@/lib/answer.evidence.ts";
import type { RiskLine } from "@/lib/answer.risk.ts";
import type { AnswerPart } from "@/lib/answer.shape.ts";
import { asks, type CallTopics, type TopicPart } from "@/lib/answer.topic.ts";
import type { Voice } from "@/lib/answer.voice.ts";
import type { Pictures } from "@/lib/picture.trail.ts";
import type { PlanItem } from "@/lib/workspace.plan.ts";
import { taskText } from "@/lib/workspace.team.ts";
import type { Mood, RecapItem } from "@/lib/workspace.turn.ts";

/**
 * One message of an answer, live or from the transcript. What a side does not know is left out: a transcript has no thoughts, no results
 * of its steps, no approvals, and nothing of how a turn went, so an earlier message has only its parts and pictures.
 */
export interface Answer {
  /** The requests no later report has than this message's. */
  newest?: readonly number[];
  parts: readonly AnswerPart[];
  /** How each text of `parts` reads, in their order (answer.voice.ts). */
  voices?: readonly Voice[];
  /** Each text of `parts` cut by task, in their order (answer.topic.ts). */
  topics?: readonly (readonly TopicPart[])[];
  /** What its calls are about. */
  about?: CallTopics;
  /** The one task he chose to see: texts about another one are left out, questions stay. */
  only?: number;
  /** Draws the Reply button at the end of each part about a task; absent for an answer about fewer than two. */
  replyPart?: ReplyPart;
  /** The Reply button on the head of each block of a report, also when it is about one task. */
  replyHead?: ReplyPart;
  /** What a picture mark in the text opens. */
  pictures: Pictures;
  /** When this message came out: on its report and on the turn's first note. */
  at?: string | null;
  /** On the first message of a reply without a report: when the reply's newest words came out, said once. */
  stamp?: string | null;
  thought?: { ms: number; text: string };
  /** The call that ended the work. */
  failedId?: string;
  /** The running turn's newest step; the group that ends with it keeps its row. */
  live?: string;
  error?: string;
  /** Approvals answered at this step, in words. */
  answered?: readonly { id: string; text: string; at?: string }[];
  /** The first message of a reply: who answers, the plan, and what a long answer brought. */
  opens?: { bots: readonly string[]; mood?: Mood; plan: PlanItem[] | null; working: ReadonlySet<string>; result: string | null };
  /** The last message of a finished reply. */
  ends?: {
    proof: readonly EvidencePart[]; look: string | null; risk: RiskLine | null; recap: readonly RecapItem[]; card?: Card | null; summary: string;
    foot: Omit<ComponentProps<typeof ReplyFooter>, "bots" | "pool" | "onAsk">;
  };
}

const SAY = words({ used: (n: number) => `Used ${n} ${n === 1 ? "tool" : "tools"}` }, { used: (n) => `Memakai ${n} tool` });

/** Draws an answer message. It reads nothing but what it is given: all of it that can change must be in the row's `from` list (draw.kept.ts). */
export function AnswerBody({ answer: a, crew, groups }: { answer: Answer; crew: Crew; groups: WorkerGroup[] }) {
  const { opens, ends } = a;
  const texts = a.parts.filter((p) => p.kind === "text");
  const said = (p: Extract<AnswerPart, { kind: "text" }>) => {
    const k = texts.indexOf(p);
    let parts = a.topics?.[k];
    let text = p.text;
    if (a.only !== undefined) {
      const kept = parts?.filter((s) => s.topic?.id === a.only || asks(s.text));
      if (!(kept?.length || asks(text))) return null;
      if (kept?.length) {
        parts = kept;
        text = kept.map((s) => s.text).join("\n\n");
      }
    }
    return <VoicedText voice={a.voices?.[k]} text={text} parts={parts} hidePaths={crew.hidePaths} reply={a.replyPart} headReply={a.replyHead} at={a.at} newest={a.newest} />;
  };
  return (
    <>
      {opens ? <SpeakerLine speaker={crew.speaker} bots={opens.bots} pool={crew.pool} mood={opens.mood} at={a.stamp} /> : <Stamp at={a.stamp} />}
      {opens?.result && <ResultLine text={opens.result} />}
      {opens?.plan && <PlanCard items={opens.plan} speaker={crew.speaker} working={opens.working} pool={crew.pool} />}
      {a.thought && <ThoughtRow {...a.thought} />}
      {a.parts.map((p, i) => (p.kind === "text" ? <PictureContext.Provider key={i} value={a.pictures}>{said(p)}</PictureContext.Provider>
        : p.kind === "count" ? <p key={i} className="text-sm text-muted-foreground">{SAY().used(p.tools)}</p>
        : <Calls key={i} part={p} about={a.about} failedId={a.failedId} live={a.live} crew={crew} groups={groups} />))}
      {a.error && <p role="alert" className="text-sm text-tone-danger-fg">{a.error}</p>}
      {a.answered?.map((x) => <AnsweredLine key={x.id} text={x.text} at={x.at} />)}
      {ends && ends.proof.length > 0 && <EvidenceLine parts={ends.proof} />}
      {ends?.look && <LookLine reason={ends.look} />}
      {ends?.risk && <RiskFold text={ends.risk.text} list={ends.risk.list.map((c) => taskText(c, crew.hidePaths))} />}
      {ends && ends.recap.length > 0 && <TeamRecap items={ends.recap} hidePaths={crew.hidePaths} onOpen={crew.onOpenWorker} />}
      {ends?.card && <div className="min-w-0"><WorkCard fold card={ends.card} onAsk={crew.onAsk} summary={ends.summary} /></div>}
      {/* One footer under a whole reply, not under each of its messages. */}
      {ends && <ReplyFooter {...ends.foot} bots={crew.roster ?? []} pool={crew.pool} onAsk={crew.onAsk} />}
    </>
  );
}

/** The calls made at one point: the steps as one line, then a card for each hand-off. */
const Calls = ({ part, about, failedId, live, crew, groups }: { part: Extract<AnswerPart, { kind: "calls" }>; about?: CallTopics; failedId?: string; live?: string; crew: Crew; groups: WorkerGroup[] }) => (
  <>
    <ToolGroup hidePaths={crew.hidePaths} failedId={failedId} tools={part.steps} about={about} live={!!live && part.steps.at(-1)?.id === live} />
    <DelegatedCards handoffs={part.handoffs} groups={groups} ctx={crew} about={about} />
  </>
);
