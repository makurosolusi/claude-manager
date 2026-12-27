import { Brain, Coffee, FileText, WifiOff, Wrench } from "lucide-react";
import { useMemo, useRef, type CSSProperties, type ReactNode } from "react";
import { BODY_FROM, FaceStateContext, SIGN_FROM, type FaceState } from "@/bots/index.ts";
import { ACT_TONE, actWords, type Act } from "@/lib/act.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { fmtSpan } from "@/lib/workspace.turn.ts";

/** The time shows once an activity has lasted this long. */
const SHOW_TIME_MS = 3000;

/** The pictures, on a 16 px grid; their movement is in act.css. */
const PICTURE: Record<Act, ReactNode> = {
  think: <g fill="currentColor" stroke="none"><circle className="act-dot" cx="3" cy="8.6" r="1.6" /><circle className="act-dot" cx="8" cy="8.6" r="1.6" /><circle className="act-dot" cx="13" cy="8.6" r="1.6" /></g>,
  write: <><path d="M3 13.2h10" opacity=".55" /><g className="act-pen"><path d="M5.2 10.8l.5-2.3 5-5 1.8 1.8-5 5z" fill="currentColor" strokeWidth="1" /></g></>,
  run: <><path d="M3.2 4.8 6.6 8l-3.4 3.2" /><path className="act-cursor" d="M8.6 11.4h4.4" /></>,
  read: <FileText x="1" y="1" width="14" height="14" strokeWidth="2.6" />,
  look: <g className="act-lens"><circle cx="7" cy="7" r="3.6" /><path d="m9.8 9.8 3.2 3.2" /></g>,
  web: <><circle cx="8" cy="8" r="6" /><g strokeWidth="1.3"><path d="M2.4 6h11.2M2.4 10h11.2" /><ellipse className="act-meridian" cx="8" cy="8" rx="2.8" ry="6" /></g></>,
  plan: <><path d="M8 4.4h5.6M8 11.6h5.6" /><path className="act-tick" d="m2.4 4.4 1.3 1.3 2.3-2.5" /><path className="act-tick" d="m2.4 11.6 1.3 1.3 2.3-2.5" /></>,
  send: <path className="act-plane" d="m13.6 2.4-11.2 4.6 4.6 2 2 4.6z m0 0-6.6 6.6" />,
  brain: <g className="act-brain"><Brain x="1" y="1" width="14" height="14" strokeWidth="2.6" /></g>,
  speak: <g strokeWidth="2.2"><path className="act-bar" d="M3.6 6v4" /><path className="act-bar" d="M8 3v10" /><path className="act-bar" d="M12.4 5v6" /></g>,
  hear: <><path className="act-sound" d="M2.4 5.6v4.8" /><path className="act-sound" d="M5.6 3v10" /><path className="act-text" d="M9 4.4h5" /><path className="act-text" d="M9 8h5" /><path className="act-text" d="M9 11.6h3" /></>,
  save: <><path d="M2.6 10.2v3.2h10.8v-3.2" /><path className="act-drop" d="M8 1.8v7.4M5 6.4l3 3 3-3" /></>,
  tool: <g className="act-wrench"><Wrench x="1" y="1" width="14" height="14" strokeWidth="2.6" /></g>,
  helpers: <g className="act-glass"><path d="M4.4 2.8h7.2M4.4 13.2h7.2M5.2 2.8c0 3 2.8 3.6 2.8 5.2 0-1.6 2.8-2.2 2.8-5.2M5.2 13.2c0-3 2.8-3.6 2.8-5.2 0 1.6 2.8 2.2 2.8 5.2" /><path d="M6.6 12.4h2.8L8 10.6z" fill="currentColor" strokeWidth=".8" /></g>,
  you: <><g className="act-bell"><path d="M8 2.2c-2.6 0-3.9 1.9-3.9 4.2 0 2.8-1.3 3.7-1.3 4.7h10.4c0-1-1.3-1.9-1.3-4.7 0-2.3-1.3-4.2-3.9-4.2z" fill="currentColor" strokeWidth="1" /></g><path d="M6.7 13.3a1.5 1.5 0 0 0 2.6 0" strokeWidth="1.5" /></>,
  failed: <><path d="M8 3.2v5.6" strokeWidth="2.2" /><circle cx="8" cy="12.2" r="1.3" fill="currentColor" stroke="none" /></>,
  done: <path d="m3.4 8.4 3 3 6.2-6.6" strokeWidth="2.2" />,
  paused: <path d="M5.6 4v8M10.4 4v8" strokeWidth="2.4" />,
  idle: <Coffee x="1" y="1" width="14" height="14" strokeWidth="2.6" />,
  asleep: <path d="M4.5 4.2h6.6l-6.6 7.6h6.6" />,
  offline: <WifiOff x="1" y="1" width="14" height="14" strokeWidth="2.6" />,
};

/** The picture of an activity in its tone. `alone`: no words stand beside it, so it carries its own name. `still`: it tells a state, so it does not move. */
export function ActMark({ act, size = 14, alone, still, className }: { act: Act; size?: number; alone?: boolean; still?: boolean; className?: string }) {
  return (
    <span data-act={act} data-still={still || undefined}{...(alone ? { role: "img", "aria-label": actWords(act) } : { "aria-hidden": true })} className={cn("act-mark inline-flex shrink-0", TONE_CLASSES[ACT_TONE[act]].text, className)}>
      <svg aria-hidden viewBox="0 0 16 16" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{PICTURE[act]}</svg>
    </span>
  );
}

/** Keeps a face's eyes open at night (sleep.theme.css) while it is busy or waits. */
const LIVE: Partial<Record<Act, "working" | "waiting">> = { think: "working", write: "working", run: "working", read: "working", look: "working", web: "working", plan: "working", send: "working", brain: "working", speak: "working", hear: "working", save: "working", tool: "working", helpers: "waiting", you: "waiting" };

const NEWS: Partial<Record<Act, FaceState>> = { you: "waiting", done: "done", failed: "trouble" };
/** Share of a person's face its activity disc takes: as large as the disc the person draws there itself (bots/person.face.tsx). */
const DISC = { head: "46%", body: "34%" };

/** How a person shows the act (docs/plans/people-faces.md). `badge`: hidden, because the person's own sign or disc tells it; the activity's disc ("now") or a
 *  resting picture ("rest") in place of the job sign, or with "-top" in place of the emblem. None under 24 px: there the badge is the one every other face wears. */
function onPerson(act: Act, size: number): { state: FaceState; covered: boolean; badge?: "hidden" | "now" | "now-top" | "rest" | "rest-top" } {
  const state = NEWS[act] ?? (LIVE[act] === "working" ? "working" : "idle");
  if (size < SIGN_FROM) return { state, covered: true };
  const head = size < BODY_FROM;
  if (state === "idle") return { state, covered: true, badge: head ? "rest" : "rest-top" };
  // The job sign says "using a tool" by moving; the emblem stands still, so from 40 px it takes the disc too. Thinking always shows its dots.
  if (state !== "working" || (head && act === "tool")) return { state, covered: false, badge: "hidden" };
  return { state, covered: true, badge: head ? "now" : "now-top" };
}

/** From this size a manager's face carries the activity's disc; below it the ring and the head say enough. */
const MANAGER_DISC_FROM = 28;
/** A manager's face (docs/plans/manager-people.md) says the rest itself; only the work, thinking included, and the helpers' hourglass get a disc. */
const managerDisc = (act: Act, size: number): "disc" | "none" => (size >= MANAGER_DISC_FROM && LIVE[act] && !["tool", "you"].includes(act) ? "disc" : "none");

/** A face that shows the activity; without `act` just the face. A person moves with it and carries the marks of the plan, a manager's face its pose and ring,
 *  any other face a badge on its lower right corner. What the child is, only the page knows: act.css finds them by `data-s` and `data-m`. */
export function ActFace({ act, size, className, children }: { act?: Act; size: number; className?: string; children: ReactNode }) {
  const px = Math.max(13, Math.round(size * 0.46));
  const { state, covered, badge } = act ? onPerson(act, size) : { state: "idle" as const, covered: false };
  const rest = act === "paused" || act === "idle" || act === "asleep" || act === "offline";
  const face = useMemo(() => ({ state, covered, rest }), [state, covered, rest]);
  return (
    <span data-act={act} data-live={act && LIVE[act]} className={cn("act-face relative inline-flex shrink-0 rounded-[26%]", className)}>
      <FaceStateContext value={face}>{children}</FaceStateContext>
      {act && (
        <span aria-hidden data-person={badge} data-manager={managerDisc(act, size)} style={{ "--badge": `${px}px`, "--out": `${-Math.round(size / 8)}px`, "--disc": size < BODY_FROM ? DISC.head : DISC.body } as CSSProperties}
          className={cn("act-badge absolute flex items-center justify-center rounded-[30%] bg-current ring-2 ring-background", TONE_CLASSES[ACT_TONE[act]].text)}>
          <ActMark act={act} size={Math.round(px * 0.82)} className="text-background" />
        </span>
      )}
    </span>
  );
}

/** Only this ticks each second, not the conversation around it. */
export function Since({ at }: { at: number }) {
  const ms = useNow(SECOND_TICK_MS) - at;
  return ms >= SHOW_TIME_MS ? <span aria-hidden className="shrink-0 text-muted-foreground tabular-nums">{fmtSpan(ms)}</span> : null;
}

/** What is being done right now, on one line: the detail is cut, never the time. Without `since` it counts from when the page first saw it. */
export function NowLine({ act, detail, since, count }: { act: Act; detail?: string; since?: number; count?: number }) {
  const key = `${act} ${detail ?? ""}`;
  const seen = useRef({ key, at: Date.now() });
  if (seen.current.key !== key) seen.current = { key, at: Date.now() };
  return (
    <p className="flex min-w-0 items-center gap-2 text-sm">
      <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-[7px]", TONE_CLASSES[ACT_TONE[act]].badge)}><ActMark act={act} size={15} /></span>
      <span className="shrink-0 font-semibold">{actWords(act, count)}</span>
      {detail && <span className="min-w-0 truncate text-muted-foreground">{detail}</span>}
      <Since at={since ?? seen.current.at} />
    </p>
  );
}
