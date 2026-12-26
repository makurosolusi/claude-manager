// The window a timeline row opens in: the same window as in the list, so the chart and the list per day never move.
import type { TimelineBar, TimelineRow } from "../../tasks/timeline.types.ts";
import { TAP } from "@/components/card.actions.tsx";
import { DetailWindow, type DetailWindowProps } from "@/components/detail.window.tsx";
import { StateHistory, StateLine } from "@/components/gantt.history.tsx";
import { RequestDetails } from "@/components/requests.details.tsx";
import { Button } from "@/components/ui/button.tsx";
import { pickTask } from "@/lib/companion.focus.ts";
import { askedText, fullDate, REQUEST_WORDS } from "@/lib/requests.words.ts";
import { taskText } from "@/lib/workspace.team.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { steps: (done: number, total: number) => `${done} of ${total} steps` },
  { steps: (done, total) => `${done} dari ${total} langkah` },
);

interface Props {
  /** The request or step that is open; null: the window is closed. */
  bar: TimelineRow | TimelineBar | null;
  /** The requests as the timeline showed them when it was opened; a step is not among them. */
  ids: readonly number[];
  onStep: (id: number) => void;
  onClose: () => void;
  /** Leads to the chat; undefined: no Ask. */
  onAsk?: () => void;
  hidePaths: boolean | undefined;
  opener?: DetailWindowProps["opener"];
}

export function RequestsTimelineWindow({ bar, ids, onStep, onClose, onAsk, hidePaths, opener }: Props) {
  if (!bar) return <DetailWindow open={false} onClose={onClose} title="" opener={opener}>{null}</DetailWindow>;
  const now = Date.now();
  const at = ids.indexOf(bar.id);
  const t = REQUEST_WORDS();
  const request = "steps" in bar;
  const { progress } = bar;
  const about = [progress && progress.total > 1 && SAY().steps(progress.done, progress.total), askedText(bar.askedAt, now)].filter(Boolean);
  // The message box is behind the window: it closes first, so the box can take the focus.
  const ask = onAsk && (() => { onClose(); setTimeout(() => { pickTask(bar.id, bar.title); onAsk(); }, 0); });
  return (
    <DetailWindow
      open
      onClose={onClose}
      opener={opener}
      walk={at < 0 ? undefined : { at, of: ids.length, onStep: (by) => onStep(ids[at + by]!) }}
      title={taskText(bar.title, hidePaths)}
      state={(
        <div className="flex min-w-0 flex-col gap-0.5 text-xs">
          <StateLine bar={bar} />
          <time className="text-muted-foreground" dateTime={new Date(bar.askedAt).toISOString()} title={fullDate(bar.askedAt)}>{about.join(" · ")}</time>
        </div>
      )}
      footer={ask && <Button type="button" size="xs" variant="outline" className={`self-start ${TAP}`} onClick={ask}>{t.ask}</Button>}
    >
      <div className="px-1 pt-1"><StateHistory bar={bar} now={now} /></div>
      {request && <RequestDetails key={bar.id} row={bar} hidePaths={hidePaths} now={now} />}
    </DetailWindow>
  );
}
