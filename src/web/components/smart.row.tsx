// The shared shape of a smart row (docs/plans/smart-request-cards.md): name, how long it has been so, one sentence, progress, when it
// was asked and the actions, each always in the same place. It knows nothing of requests or tasks.
import type { ReactNode } from "react";
import { Clock3, type LucideIcon } from "lucide-react";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";

/** A moment: what the row shows and the full date behind it. */
export interface SmartTime { at: number; text: string; full: string }

interface SmartRowProps {
  name: string;
  /** Under the name: where it belongs. */
  sub?: ReactNode;
  /** The fixed slot; `label` says it in words. */
  still?: SmartTime & { label: string; tone: ToneKey };
  sentence: { text: string; tone: ToneKey; Icon: LucideIcon };
  /** Only for more than one step. */
  progress?: { done: number; total: number; text: string };
  asked?: SmartTime;
  /** Opens under the row. With neither this nor `href`, the row does not open. */
  toggle?: { expanded: boolean; controls: string; onClick: () => void };
  /** The row is a link to its own page. */
  href?: string;
  actions?: ReactNode;
}

const Stamp = ({ at, full, children }: { at: number; full: string; children: ReactNode }) => (
  <time dateTime={new Date(at).toISOString()} title={full}>{children}</time>
);

/** One line from 40rem, in fixed columns so the ages line up; stacked below that. */
export function SmartRow({ name, sub, still, sentence, progress, asked, toggle, href, actions }: SmartRowProps) {
  const { Icon } = sentence;
  const body = (
    <>
      <span aria-hidden className={cn("col-start-1 col-end-2 row-start-1 row-end-5 w-0.5 self-stretch rounded-full @[40rem]:row-end-3", TONE_CLASSES[sentence.tone].dot)} />
      <span className="col-start-2 row-start-1 flex min-w-0 flex-col">
        <span title={name} className="line-clamp-2 text-sm font-medium break-words">{name}</span>
        {sub && <span className="truncate text-xs text-muted-foreground">{sub}</span>}
      </span>
      <span className="col-start-3 row-start-1 min-w-0 justify-self-end text-xs whitespace-nowrap tabular-nums @[40rem]:col-start-5">
        {still && (
          <Stamp at={still.at} full={still.full}>
            <span className={cn("flex items-center gap-1", still.tone === "neutral" ? "text-muted-foreground" : cn("font-medium", TONE_CLASSES[still.tone].text))}>
              {still.tone !== "neutral" && <Clock3 aria-hidden className="size-3" />}
              <span aria-hidden>{still.text}</span>
              <span className="sr-only">{still.label}</span>
            </span>
          </Stamp>
        )}
      </span>
      <span title={sentence.text} className={cn("col-start-2 col-end-4 flex min-w-0 items-start gap-1 text-xs @[40rem]:col-end-3 @[40rem]:row-start-2", sentence.tone === "neutral" ? "text-muted-foreground" : TONE_CLASSES[sentence.tone].text)}>
        <Icon aria-hidden className="mt-0.5 size-3 shrink-0" />
        <span className="line-clamp-2 min-w-0 break-words">{sentence.text}</span>
      </span>
      {progress && (
        <span className="col-start-2 col-end-4 flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground tabular-nums @[40rem]:col-start-3 @[40rem]:row-start-1">
          <span aria-hidden className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-muted"><span className="block h-full bg-primary" style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }} /></span>
          {progress.text}
        </span>
      )}
      {asked && (
        <span className="col-start-2 col-end-4 min-w-0 text-xs whitespace-nowrap text-muted-foreground @[40rem]:col-start-4 @[40rem]:col-end-5 @[40rem]:row-start-1">
          <Stamp at={asked.at} full={asked.full}>{asked.text}</Stamp>
        </span>
      )}
    </>
  );
  const box = "grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] content-start gap-x-2 gap-y-0.5 rounded-md px-1 py-1.5 text-left @[40rem]:grid-cols-[auto_minmax(0,1fr)_6rem_10rem_4.5rem]";
  return (
    <div className="flex min-w-0 flex-col @[40rem]:flex-row @[40rem]:items-center @[40rem]:gap-x-2">
      {toggle
        ? <button type="button" aria-expanded={toggle.expanded} aria-controls={toggle.controls} onClick={toggle.onClick} className={cn(box, "cursor-pointer hover:bg-surface-hover", FOCUS)}>{body}</button>
        : href
        ? <a href={href} className={cn(box, "hover:bg-surface-hover", FOCUS)}>{body}</a>
        : <div className={box}>{body}</div>}
      {actions && <div className="flex min-w-0 px-2 pb-1 @[40rem]:w-44 @[40rem]:shrink-0 @[40rem]:justify-end @[40rem]:pb-0 @[56rem]:w-60">{actions}</div>}
    </div>
  );
}
