import type { MouseEvent } from "react";
import type { Topic } from "../../board/board.types.ts";
import { TAP } from "@/components/card.actions.tsx";
import { cn } from "@/lib/cn.ts";
import { useOpenRequest, type RequestRef } from "@/lib/request.open.ts";
import { topicIcon } from "@/lib/topic.icon.ts";
import { taskText } from "@/lib/workspace.team.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { about: "About: ", open: (name: string) => `Open details: ${name}` },
  { about: "Tentang: ", open: (name) => `Buka detail: ${name}` },
);

/** A request's colour, by `Topic.hue`: its bar, and its picture's. Never the one cue. */
export const TOPIC_COLOR: Record<Topic["hue"], string> = { 0: "bg-(--bot-violet)", 1: "bg-(--bot-teal)", 2: "bg-(--bot-pink)", 3: "bg-(--bot-cyan)" };
const TOPIC_TEXT: Record<Topic["hue"], string> = { 0: "text-(--bot-violet)", 1: "text-(--bot-teal)", 2: "text-(--bot-pink)", 3: "text-(--bot-cyan)" };

/** What the request is about, in its colour; 14px, and 12px in small text. */
function TopicPicture({ name, hue }: { name: string; hue: Topic["hue"] | undefined }) {
  const Icon = topicIcon(name);
  return <Icon aria-hidden className={cn("size-[min(1em,0.875rem)] shrink-0", hue === undefined ? "text-muted-foreground" : TOPIC_TEXT[hue])} />;
}

/** The request a task (`T-n`, a request or one of its steps) belongs to. */
export function topicOfStep(topics: readonly Topic[] | undefined, stepId: string): Topic | undefined {
  const id = Number(/\d+$/.exec(stepId)?.[0]);
  return topics?.find((t) => t.id === id || t.steps.includes(id));
}

/** The request a helper works or worked on; a run is keyed by its call id, else its task id. */
export const topicOfRun = (topics: readonly Topic[] | undefined, ...keys: (string | undefined)[]): Topic | undefined =>
  topics?.find((t) => keys.some((k) => !!k && t.runs.includes(k)));

/** "About: <name>", for a control whose own label hides its text from screen readers. */
export const topicAbout = (topic: Pick<Topic, "name">, hidePaths: boolean | undefined): string => `${SAY().about}${taskText(topic.name, hidePaths)}`;

/** What makes a button open `topic`'s details; null where nothing can open them, so the marker stays plain text. */
export function useOpenButton(topic: Topic | undefined, hidePaths: boolean | undefined, walk?: readonly RequestRef[]) {
  const open = useOpenRequest();
  if (!open || !topic) return null;
  return {
    type: "button" as const,
    "aria-haspopup": "dialog" as const,
    "aria-label": SAY().open(taskText(topic.name, hidePaths)),
    onClick: (e: MouseEvent<HTMLElement>) => {
      // Safari does not focus a clicked button, and the window gives the focus back to what had it.
      e.currentTarget.focus?.({ preventScroll: true });
      open(topic, walk, e.currentTarget);
    },
  };
}

/** Words a click opens: brighter than the small grey text around them and with a line under them at rest, so nobody has to try. */
export const OPENS = "text-foreground underline decoration-foreground/35 underline-offset-2 group-hover/open:decoration-foreground";

/** A name that is a title takes two lines before it is cut. */
const WRAPPED = "min-w-0 line-clamp-2 text-left [overflow-wrap:anywhere]";

/** A `TopicTag` that opens the request's details, where the page can. `walk`: what Previous and Next go through. */
export function TopicOpen({ topic, hidePaths, className, walk, wrap = false }: { topic: Topic; hidePaths: boolean | undefined; className?: string; walk?: readonly RequestRef[]; wrap?: boolean }) {
  const button = useOpenButton(topic, hidePaths, walk);
  if (!button) return <TopicTag topic={topic} hidePaths={hidePaths} className={className} wrap={wrap} />;
  const name = taskText(topic.name, hidePaths);
  return (
    // The wrapper takes the room `className` asks for; the button is only as wide as its words.
    <span className={cn("flex min-w-0", className)}>
      <button {...button} title={name} data-card="topic" data-card-value={topic.id} className={cn("group/open flex max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-sm focus-ring", TAP)}>
        <TopicPicture name={topic.name} hue={topic.hue} />
        <span className={cn(wrap ? WRAPPED : "min-w-0 truncate", OPENS)}>{name}</span>
      </button>
    </span>
  );
}

/** Which request this is about: its picture and its name. `dotOnly` (the picture alone): the name is already on screen beside it, so only screen readers get it again. */
export function TopicTag({ topic, hidePaths, className, dotOnly = false, about, wrap = false }: { topic: Pick<Topic, "name"> & Partial<Pick<Topic, "hue">>; hidePaths: boolean | undefined; className?: string; dotOnly?: boolean; about?: string; wrap?: boolean }) {
  const name = taskText(topic.name, hidePaths);
  return (
    <span title={`${about ?? ""}${name}`} className={cn("flex min-w-0 items-center gap-1.5", className)}>
      <TopicPicture name={topic.name} hue={topic.hue} />
      <span className={dotOnly ? "sr-only" : wrap ? WRAPPED : "min-w-0 truncate"}>{about ?? <span className="sr-only">{SAY().about}</span>}{name}</span>
    </span>
  );
}
