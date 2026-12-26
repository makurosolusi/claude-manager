// The shared shape of a smart row (docs/plans/smart-request-cards.md): name, how long it has been so, one sentence, progress, when it
// was asked and the actions, each always in the same place. It knows nothing of requests or tasks.
import type { ReactNode } from "react";
import { Clock3, type LucideIcon } from "lucide-react";
import { FOCUS } from "@/components/workspace.header.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";

/** A moment: what the row shows and the full date behind it. */
export interface SmartTime { at: number; text: string; full: string; /** A long text takes a second line instead of running out of the row. */ wraps?: boolean }

interface SmartRowProps {
  name: string;
  /** Under the name: where it belongs. */
  sub?: ReactNode;
  /** The fixed slot; `label` says it in words. */
  still?: SmartTime & { label: string; tone: ToneKey };
  /** `quiet`: muted text, only the icon keeps the tone (tinted text can read as a link). */
  sentence: { text: string; tone: ToneKey; Icon: LucideIcon; quiet?: boolean };
  /** Only for more than one step. */
  progress?: { done: number; total: number; text: string };
  asked?: SmartTime;
  /** Opens under the row. With neither this nor `href`, the row does not open. */
  toggle?: { expanded: boolean; controls: string; onClick: () => void };
  /** The row is a link to its own page. */
  href?: string;
  actions?: ReactNode;
  /** The actions are one icon button: on a phone it sits in the row's corner instead of on a line of its own. */
  lone?: boolean;
}

const Stamp = ({ at, full, children }: { at: number; full: string; children: ReactNode }) => (
  <time dateTime={new Date(at).toISOString()} title={full}>{children}</time>
);

/**
 * Wide only from 54rem, where the name keeps about 20rem: ages in fixed columns at the right so they line up, the sentence under all of
 * them, and no progress column in a row without progress. Stacked below that.
 */
export function SmartRow({ name, sub, still, sentence, progress, asked, toggle, href, actions, lone }: SmartRowProps) {
  const { Icon } = sentence;
  // Keeps the lower lines clear of the corner button.
  const clear = lone && "max-sm:pr-11";
  const body = (
    <>
      <span aria-hidden className={cn("col-start-1 col-end-2 row-start-1 row-end-5 w-0.5 self-stretch rounded-full @[54rem]:row-end-3", TONE_CLASSES[sentence.tone].dot)} />
      <span className="col-start-2 row-start-1 flex min-w-0 flex-col">
        <span title={name} className="line-clamp-2 text-sm font-medium break-words">{name}</span>
        {sub && <span className="truncate text-xs text-muted-foreground">{sub}</span>}
      </span>
      <span className="col-start-3 row-start-1 min-w-0 justify-self-end text-xs whitespace-nowrap tabular-nums @[54rem]:col-start-5">
        {still && (
          <Stamp at={still.at} full={still.full}>
            <span className={cn("flex items-center gap-1", still.tone === "neutral" ? "text-muted-foreground" : cn("font-medium", TONE_CLASSES[still.tone].text))}>
              {/* An empty text shows nothing; the label and the title still say it. */}
              {still.text && still.tone !== "neutral" && <Clock3 aria-hidden className="size-3" />}
              {still.text && <span aria-hidden>{still.text}</span>}
              <span className="sr-only">{still.label}</span>
            </span>
          </Stamp>
        )}
      </span>
      <span title={sentence.text} className={cn("col-start-2 col-end-4 flex min-w-0 items-start gap-1 text-xs @[54rem]:col-end-6 @[54rem]:row-start-2", sentence.tone === "neutral" || sentence.quiet ? "text-muted-foreground" : TONE_CLASSES[sentence.tone].text, clear)}>
        <Icon aria-hidden className={cn("mt-0.5 size-3 shrink-0", sentence.quiet && TONE_CLASSES[sentence.tone].text)} />
        <span className="line-clamp-2 min-w-0 break-words">{sentence.text}</span>
      </span>
      {progress && (
        <span className={cn("col-start-2 col-end-4 flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground tabular-nums @[54rem]:col-start-3 @[54rem]:row-start-1", clear)}>
          <span aria-hidden className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-muted"><span className="block h-full bg-primary" style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }} /></span>
          {progress.text}
        </span>
      )}
      {asked && (
        <span className={cn("col-start-2 col-end-4 min-w-0 text-xs text-muted-foreground @[54rem]:col-start-4 @[54rem]:col-end-5 @[54rem]:row-start-1", asked.wraps ? "break-words" : "whitespace-nowrap", clear)}>
          <Stamp at={asked.at} full={asked.full}>{asked.text}</Stamp>
        </span>
      )}
    </>
  );
  const box = "grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] content-start gap-x-2 gap-y-0.5 rounded-md px-1 py-1.5 text-left @[54rem]:grid-cols-[auto_minmax(0,1fr)_fit-content(6rem)_10rem_4.5rem]";
  return (
    <div className={cn("flex min-w-0 flex-col @[54rem]:flex-row @[54rem]:items-center @[54rem]:gap-x-2", lone && "max-sm:relative")}>
      {toggle
        ? <button type="button" aria-expanded={toggle.expanded} aria-controls={toggle.controls} onClick={toggle.onClick} className={cn(box, "cursor-pointer hover:bg-surface-hover", FOCUS)}>{body}</button>
        : href
        ? <a href={href} className={cn(box, "hover:bg-surface-hover", FOCUS)}>{body}</a>
        : <div className={box}>{body}</div>}
      {/* A form opened from the menu needs the full line again. */}
      {actions && <div className={cn("flex min-w-0 px-2 pb-1 @[54rem]:w-44 @[54rem]:shrink-0 @[54rem]:justify-end @[54rem]:pb-0 @[60rem]:w-60", lone && "max-sm:not-has-[form]:absolute max-sm:not-has-[form]:right-0 max-sm:not-has-[form]:bottom-0 max-sm:not-has-[form]:pb-0 max-sm:[&>div]:py-0")}>{actions}</div>}
    </div>
  );
}
