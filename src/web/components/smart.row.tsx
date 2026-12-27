// The shared shape of a smart row (docs/plans/smart-request-cards.md): name, how long it has been so, one sentence, progress, when it
// was asked and the actions, each always in the same place. It knows nothing of requests or tasks.
import type { ReactNode } from "react";
import { Clock3, type LucideIcon } from "lucide-react";
import { StateBadge, type StateMotion } from "@/components/state.badge.tsx";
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
  /** Tone, icon and motion go to the badge before the name. `quiet`: muted text (tinted text can read as a link). */
  /** `unseen`: for a screen reader only; the badge still shows. */
  sentence: { text: string; tone: ToneKey; Icon: LucideIcon; motion?: StateMotion; quiet?: boolean; unseen?: boolean };
  /** Only for more than one step. */
  progress?: { done: number; total: number; text: string };
  asked?: SmartTime;
  /** Opens the row's window. With neither this nor `href`, the row does not open. */
  onOpen?: () => void;
  /** The row is a link to its own page. */
  href?: string;
  actions?: ReactNode;
  /** The actions are one icon button: on a phone it sits in the row's corner instead of on a line of its own. */
  lone?: boolean;
  /** The row is from before a reload: its actions stay in place, disabled. */
  stale?: boolean;
  /** Picture buttons, beside the row's button (never inside it): a line under the text, or in the wide layout at the end of the name column. */
  media?: ReactNode;
  /** In the wide layout the actions never wrap, and they start at one place with the last ones at the right edge. */
  oneLine?: boolean;
}

const Stamp = ({ at, full, children }: { at: number; full: string; children: ReactNode }) => (
  <time dateTime={new Date(at).toISOString()} title={full}>{children}</time>
);

/** The line between rows of a list: it starts at the text column (the badge and its gap), not under the badge. */
export const ROW_RULE = "relative not-first:before:absolute not-first:before:top-0 not-first:before:right-1 not-first:before:left-10 not-first:before:h-px not-first:before:bg-border";

/** A first action without a border (Ask, "⋯") is pulled out by its padding, so what is seen starts under the name. */
const AT_TEXT = "[&>div>span:first-child]:-ml-1.5 @[54rem]:[&>div>span:first-child]:ml-0";

/** Only the buttons' line (not a form opened in its place); its icons go to the right edge. */
const ONE_LINE = "@[54rem]:[&>div]:flex-nowrap @[54rem]:w-60 @[54rem]:[&>div]:w-full @[54rem]:[&>div>span:last-child]:ml-auto @[60rem]:w-80";

/** The columns of the wide layout; a row with pictures lends them to its button through a subgrid. */
const WIDE_COLS = "@[54rem]:grid-cols-[auto_minmax(0,1fr)_fit-content(6rem)_10rem_4.5rem]";
/** Keeps the text clear of the pictures at the end of the name column. */
const BEFORE_MEDIA = "@[54rem]:pr-28";

/**
 * Wide only from 54rem, where the name keeps about 20rem: ages in fixed columns at the right so they line up, the sentence under all of
 * them, and no progress column in a row without progress. Stacked below that.
 */
export function SmartRow({ name, sub, still, sentence, progress, asked, onOpen, href, actions, lone, stale, media, oneLine }: SmartRowProps) {
  // Keeps the lower lines clear of the corner button.
  const clear = lone && "max-sm:pr-11";
  const body = (
    <>
      <span className="col-start-1 row-start-1 row-end-3 mt-0.5 flex self-start">
        <StateBadge tone={sentence.tone} Icon={sentence.Icon} motion={sentence.motion} />
      </span>
      <span className={cn("col-start-2 row-start-1 flex min-w-0 flex-col", media && BEFORE_MEDIA)}>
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
      {sentence.unseen ? <span className="sr-only">{sentence.text}</span> : (
        <span title={sentence.text} className={cn("col-start-2 col-end-4 flex min-w-0 text-xs @[54rem]:col-end-6 @[54rem]:row-start-2", sentence.tone === "neutral" || sentence.quiet ? "text-muted-foreground" : TONE_CLASSES[sentence.tone].text, clear, media && cn("@[54rem]:col-end-3", BEFORE_MEDIA))}>
          <span className="line-clamp-2 min-w-0 break-words">{sentence.text}</span>
        </span>
      )}
      {progress && (
        <span className={cn("col-start-2 col-end-4 flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground tabular-nums @[54rem]:col-start-3 @[54rem]:row-start-1 @[54rem]:content-start @[54rem]:gap-y-1", clear)}>
          <span aria-hidden className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-muted"><span className={cn("block h-full", TONE_CLASSES[sentence.tone].dot)} style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }} /></span>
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
  const box = cn("grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)_auto] content-start gap-x-2 gap-y-0.5 rounded-md px-1 py-1.5 text-left", WIDE_COLS);
  // The list around a row with pictures keeps the same inset as a row's own, so its columns stand where the others' do.
  const sized = cn(box, media && "@[54rem]:-mx-1 @[54rem]:col-span-full @[54rem]:row-start-1 @[54rem]:grid-cols-subgrid");
  const main = onOpen
    ? <button type="button" aria-haspopup="dialog" onClick={onOpen} className={cn(sized, "cursor-pointer hover:bg-surface-hover", FOCUS)}>{body}</button>
    : href
    ? <a href={href} className={cn(sized, "hover:bg-surface-hover", FOCUS)}>{body}</a>
    : <div className={sized}>{body}</div>;
  return (
    <div className={cn("flex min-w-0 flex-col @[54rem]:flex-row @[54rem]:items-center @[54rem]:gap-x-2", lone && "max-sm:relative")}>
      {media ? (
        <div className={cn("flex min-w-0 flex-1 flex-col @[54rem]:grid @[54rem]:gap-x-2 @[54rem]:px-1", WIDE_COLS)}>
          {main}
          {/* pl-10 is where the text starts, as for the actions. */}
          <div data-media className="flex gap-1.5 pb-1 pl-10 empty:hidden @[54rem]:col-start-2 @[54rem]:row-start-1 @[54rem]:self-center @[54rem]:justify-self-end @[54rem]:p-0">{media}</div>
        </div>
      ) : main}
      {/* A form opened from the menu needs the full line again. */}
      {actions && <fieldset disabled={stale} className={cn("flex min-w-0 pr-2 pb-1 pl-10 has-[form]:pl-2 @[54rem]:w-44 @[54rem]:shrink-0 @[54rem]:justify-end @[54rem]:pb-0 @[54rem]:pl-2 @[60rem]:w-60", AT_TEXT, oneLine && ONE_LINE, lone && "max-sm:not-has-[form]:absolute max-sm:not-has-[form]:right-0 max-sm:not-has-[form]:bottom-0 max-sm:not-has-[form]:pb-0 max-sm:not-has-[form]:pl-0 max-sm:[&>div]:py-0")}>{actions}</fieldset>}
    </div>
  );
}
