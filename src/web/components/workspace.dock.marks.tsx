// The pictures before the words of the workspace's cards (docs/plans/marks-everywhere.md). Words are cut, never the picture.
import type { ReactNode } from "react";
import { Bot, Brain, CircleCheck, CircleHelp, ClipboardCheck, Clock, Hammer, Hourglass, TriangleAlert, type LucideIcon } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { notChecked } from "@/components/workspace.team.tsx";
import { cn } from "@/lib/cn.ts";

const AT_WORDS = "mr-1 align-[-0.125em]";

/** One picture before words, in their line and tone. */
export const Mark = ({ icon: Icon, className }: { icon: LucideIcon; className?: string }) => <Icon aria-hidden className={cn("inline size-3 shrink-0", AT_WORDS, className)} />;

/** `ActMark` set the same way. */
export const ActBefore = ({ act, still }: { act: "think" | "you" | "failed" | "look"; still?: boolean }) => <ActMark act={act} size={12} still={still} className={AT_WORDS} />;

/** The picture of "not checked yet", or of a check that failed. */
export const uncheckedIcon = (failed?: boolean): LucideIcon => (failed ? TriangleAlert : CircleHelp);

// The states a closed card counts, in both languages; each is a whole part of its line, with or without its number.
const STATES: [RegExp, () => ReactNode][] = [
  [/working|bekerja/, () => <ActBefore act="think" />],
  [/waits? for you|menunggu Anda/, () => <ActBefore act="you" />],
  [/running|berjalan/, () => <ActBefore act="think" />],
  [/waiting for you/, () => <ActBefore act="you" />],
  [/needs? checking|perlu diperiksa/, () => <Mark icon={ClipboardCheck} />],
  [/stuck or failed|failed|macet atau gagal|gagal/, () => <ActBefore act="failed" />],
  [/waiting for the team|menunggu tim/, () => <Mark icon={Hourglass} />],
  [/in progress|sedang dikerjakan/, () => <Mark icon={Hammer} />],
  [/finished|done|selesai/, () => <Mark icon={CircleCheck} />],
  [/due|jatuh tempo/, () => <Mark icon={Clock} />],
  [/overdue|terlambat/, () => <Mark icon={TriangleAlert} />],
  [/free|luang/, () => <Mark icon={Bot} />],
  [/learned|dipelajari/, () => <Mark icon={Brain} />],
];
const PARTS = STATES.map(([words, mark]) => [new RegExp(`^(?:[\\d.,]+ )?(?:${words.source})$`), mark] as const);

function markOf(part: string): ReactNode {
  if (part === notChecked(false) || part === notChecked(true)) return <Mark icon={uncheckedIcon(part === notChecked(true))} />;
  return PARTS.find(([re]) => re.test(part))?.[1]() ?? null;
}

/** A closed card's line with a picture before each state it counts. The words stay as they are, so the spoken name does too. */
export const factMarks = (fact: string): ReactNode => fact.split(" · ").map((part, i) => <span key={i}>{i > 0 && " · "}{markOf(part)}{part}</span>);
