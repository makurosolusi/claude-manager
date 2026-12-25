import type { Topic } from "../../board/board.types.ts";
import { TopicTag } from "@/components/topic.tag.tsx";
import { taskText } from "@/lib/workspace.team.ts";

// The task a reply is about, over the message box and on the sent message. These places do not know the privacy setting, so a
// path in a task's name stays masked.

/** Its name, or `T-n` while the page does not know the task. */
export const replyTaskName = (task: number, topic: Topic | undefined): string => (topic ? taskText(topic.name, undefined) : `T-${task}`);

/** Its colour dot and name, or `T-n`; one line, cut where there is no room. */
export const ReplyTask = ({ task, topic, className = "" }: { task: number; topic: Topic | undefined; className?: string }) =>
  topic ? <TopicTag topic={topic} hidePaths={undefined} className={className} /> : <span className={className}>{replyTaskName(task, topic)}</span>;
