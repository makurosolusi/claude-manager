import type { Topic } from "../../board/board.types.ts";
import { cn } from "@/lib/cn.ts";
import { taskText } from "@/lib/workspace.team.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ about: "About: " }, { about: "Tentang: " });

/** A request's colour, by `Topic.hue`. Only ever a dot or a bar beside its name, never the one cue. */
export const TOPIC_COLOR: Record<Topic["hue"], string> = { 0: "bg-(--bot-violet)", 1: "bg-(--bot-teal)", 2: "bg-(--bot-pink)", 3: "bg-(--bot-cyan)" };

/** The request a task (`T-n`, a request or one of its steps) belongs to. */
export function topicOfStep(topics: readonly Topic[] | undefined, stepId: string): Topic | undefined {
  const id = Number(/\d+$/.exec(stepId)?.[0]);
  return topics?.find((t) => t.id === id || t.steps.includes(id));
}

/** The request a running helper works on; a run is keyed by its call id, else its task id. */
export const topicOfRun = (topics: readonly Topic[] | undefined, ...keys: (string | undefined)[]): Topic | undefined =>
  topics?.find((t) => keys.some((k) => !!k && t.runs.includes(k)));

/** "About: <name>", for a control whose own label hides its text from screen readers. */
export const topicAbout = (topic: Pick<Topic, "name">, hidePaths: boolean | undefined): string => `${SAY().about}${taskText(topic.name, hidePaths)}`;

/** Which request this is about: its colour dot and its name. `dotOnly`: the name is already on screen beside it, so only screen readers get it again. */
export function TopicTag({ topic, hidePaths, className, dotOnly = false, about }: { topic: Pick<Topic, "name"> & Partial<Pick<Topic, "hue">>; hidePaths: boolean | undefined; className?: string; dotOnly?: boolean; about?: string }) {
  const name = taskText(topic.name, hidePaths);
  return (
    <span title={`${about ?? ""}${name}`} className={cn("flex min-w-0 items-center gap-1.5", className)}>
      {topic.hue !== undefined && <span aria-hidden className={cn("size-2 shrink-0 rounded-full", TOPIC_COLOR[topic.hue])} />}
      <span className={dotOnly ? "sr-only" : "min-w-0 truncate"}>{about ?? <span className="sr-only">{SAY().about}</span>}{name}</span>
    </span>
  );
}
