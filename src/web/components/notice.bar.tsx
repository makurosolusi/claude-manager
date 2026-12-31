import { useEffect, useRef, type ReactNode } from "react";
import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { words } from "../../lang/lang.ts";

/** Auto-dismiss delay per tone; danger/warning/info stay until closed. */
export const NOTICE_AUTO_DISMISS_MS = { success: 8000 } as const;

/** A one-shot timer that can be paused and resumed; the time left carries over. */
export interface PausableTimer { pause: () => void; resume: () => void; cancel: () => void }

/** Calls `onDone` after `ms` of running time; time spent paused does not count. */
export function pausableTimer(ms: number, onDone: () => void, now: () => number = Date.now): PausableTimer {
  let left = ms;
  let startedAt = 0;
  let handle: ReturnType<typeof setTimeout> | null = null;
  const resume = () => {
    if (handle) return;
    startedAt = now();
    handle = setTimeout(onDone, left);
  };
  const stop = () => {
    if (!handle) return;
    clearTimeout(handle);
    handle = null;
  };
  const pause = () => {
    if (!handle) return;
    stop();
    left = Math.max(0, left - (now() - startedAt));
  };
  resume();
  return { pause, resume, cancel: stop };
}

interface Props {
  tone: "success" | "danger" | "warning" | "info";
  children: ReactNode;
  /** Omitted: the notice can't be closed here. */
  onClose?: () => void;
  /** Override the tone default; 0 disables auto-dismiss. */
  autoDismissMs?: number;
  /** The one thing to do about it: a link (`href`) or a button (`onClick`). */
  action?: { label: string; href?: string; onClick?: () => void };
  /** The floating card of a toast: normal text, and the tone only in one icon. */
  floating?: boolean;
}

const ICONS = { success: CircleCheck, info: Info, warning: TriangleAlert, danger: CircleAlert } as const;
// The look of every floating card; the message cards use these too.
export const CARD = "rounded-xl border bg-card p-3 text-card-foreground shadow-lg";
// The one layout of a floating card: this slot (face or icon), gap-3, one text column, then the cross. The column's `pt-0.5`
// centres its first line on the slot.
export const LEAD = "flex size-6 shrink-0 items-center justify-center";
export const COLUMN = "min-w-0 flex-1 pt-0.5 [overflow-wrap:anywhere]";
export const CLOSE = "flex shrink-0 items-center justify-center p-0.5 outline-hidden max-sm:min-h-11 max-sm:min-w-11 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
export const QUIET_CLOSE = "rounded-md text-muted-foreground hover:bg-accent hover:text-foreground max-sm:-my-3 max-sm:-mr-3";

export const SAY = words({ dismiss: "Dismiss notice" }, { dismiss: "Tutup pemberitahuan" });
const ACTION = "shrink-0 self-center rounded-sm font-medium underline underline-offset-2 outline-hidden hover:opacity-70 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:-my-2 max-sm:inline-flex max-sm:min-h-11 max-sm:items-center";

/** Inline notice bar; success/info are polite status, danger is an alert. The auto-dismiss pauses while hovered or focused. */
export function NoticeBar({ tone, children, onClose, autoDismissMs, action, floating }: Props) {
  const Icon = ICONS[tone];
  const ms = onClose ? (autoDismissMs ?? (tone === "success" ? NOTICE_AUTO_DISMISS_MS.success : 0)) : 0;
  const timer = useRef<PausableTimer | null>(null);
  useEffect(() => {
    if (!ms || !onClose) return;
    const t = pausableTimer(ms, onClose);
    timer.current = t;
    return () => { t.cancel(); timer.current = null; };
  }, [ms, onClose]); // not `children`: new content must not keep a toast up forever

  const held = useRef({ hover: false, focus: false });
  const hold = (k: "hover" | "focus", on: boolean) => {
    held.current[k] = on;
    if (held.current.hover || held.current.focus) timer.current?.pause();
    else timer.current?.resume();
  };
  const alert = tone === "danger";
  return (
    <div
      role={alert ? "alert" : "status"}
      aria-live={alert ? undefined : "polite"}
      onMouseEnter={() => hold("hover", true)}
      onMouseLeave={() => hold("hover", false)}
      onFocus={() => hold("focus", true)}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hold("focus", false); }}
      className={`flex items-start gap-3 text-sm ${floating ? CARD : `rounded-md px-3 py-2 ${TONE_CLASSES[tone].badge}`}`}
    >
      {floating && <span aria-hidden className={LEAD}><Icon className={`size-4 ${TONE_CLASSES[tone].text}`} /></span>}
      <div className={floating ? COLUMN : "min-w-0 flex-1 [overflow-wrap:anywhere]"}>{children}</div>
      {action && (action.href
        ? <a href={action.href} onClick={action.onClick} className={ACTION}>{action.label}</a>
        : <button type="button" onClick={action.onClick} className={ACTION}>{action.label}</button>)}
      {onClose && <button
        type="button"
        aria-label={SAY().dismiss}
        onClick={onClose}
        className={`${CLOSE} ${floating ? QUIET_CLOSE : "rounded-sm hover:opacity-70 max-sm:-my-2 max-sm:-mr-2"}`}
      >
        <X aria-hidden className="size-4" />
      </button>}
    </div>
  );
}
