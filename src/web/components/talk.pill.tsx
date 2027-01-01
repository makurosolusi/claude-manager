import { useCallback, useSyncExternalStore } from "react";
import { PhoneOff } from "lucide-react";
import { pictureOpen, useCompanionMode } from "@/components/companion.layer.tsx";
import { liveLabel, useChatDrawn } from "@/components/conversation.button.tsx";
import { KEPT_HIDDEN } from "@/components/keep.tsx";
import { LiveDot } from "@/components/live.dot.tsx";
import { IconButton } from "@/components/ui/icon.button.tsx";
import { centralHref } from "@/lib/central.ts";
import { cn } from "@/lib/cn.ts";
import { isRunning, stopConversation, useAppConversation, type AppConversation } from "@/lib/conversation.app.ts";
import type { ConvState } from "@/lib/conversation.vad.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { words } from "../../lang/lang.ts";

// The running talk in the header (T-2469), when nothing else on screen shows it: the companion's face is away and the talk's own chat
// is not in sight. So the open microphone always has one sign, with End.

const SAY = words(
  { talk: "Voice conversation", open: "Open its chat", end: "End conversation" },
  { talk: "Percakapan suara", open: "Buka chat-nya", end: "Akhiri percakapan" },
);

/** The message box (workspace.composer.tsx COMPOSER_ID), repeated so this header part does not load the whole composer. */
export const COMPOSER_SELECTOR = "#workspace-composer";
const AWAY = `[inert], [${KEPT_HIDDEN}]`;

/** The chat's buttons can be seen: not folded away, and nothing laid over the chat (both make it inert). */
export const composerSeen = (): boolean => [...document.querySelectorAll(COMPOSER_SELECTOR)].some((el) => !el.closest(AWAY));

/** `look`, asked again while `on` whenever the page covers, folds away or brings something; `server` is the answer without a page. */
export function usePageLook(on: boolean, look: () => boolean, server: boolean): boolean {
  const watch = useCallback((again: () => void) => {
    if (!on) return () => {};
    const seen = new MutationObserver(again);
    seen.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["inert", "open", KEPT_HIDDEN] });
    return () => seen.disconnect();
  }, [on]);
  return useSyncExternalStore(watch, look, () => server);
}

/** The running talk while nothing else on screen shows it, else null. */
export function useTalkUnseen(): AppConversation | null {
  const conv = useAppConversation();
  const on = isRunning(conv);
  const face = useCompanionMode() === "on";
  const chat = useChatDrawn(on ? conv.activeId : null);
  const look = () => on && ((face && !pictureOpen(document)) || (chat && composerSeen()));
  const shown = usePageLook(on, look, face || chat);
  return on && !conv.popOut && !shown ? conv : null; // popped out, that window shows it
}

const STATES: readonly ConvState[] = ["starting", "listening", "adding", "hearing", "transcribing", "sending", "thinking", "speaking", "paused"];
/** The state without the advice after its dash, which has no room here. */
const shortLabel = (s: ConvState, hearing: boolean): string => liveLabel(s, hearing).split(" — ")[0]!;

/** The pill: a dot and the state (opens the talk's chat), and End. */
export function TalkPill() {
  const conv = useTalkUnseen();
  if (!conv?.activeId) return null;
  const t = SAY(), id = conv.activeId, paused = conv.state === "paused";
  return (
    <div role="group" aria-label={t.talk} data-talk-pill="" className={cn("inline-flex h-8 flex-none items-center rounded-full text-xs font-medium whitespace-nowrap max-sm:h-11", paused ? "bg-foreground/[0.04] text-foreground" : "bg-tone-info/10 text-foreground")}>
      <a href={id === conv.centralId ? centralHref(id) : hashHref("/workspace", { chat: id })} title={`${liveLabel(conv.state, conv.hearing)} · ${t.open}`}
        className="inline-flex h-full items-center gap-2 rounded-full pl-3 focus-ring">
        <LiveDot tone={paused ? "neutral" : "info"} label="" />
        <span className="grid text-left">
          {/* Every state's words, unseen, hold the width of the widest: the header stays still when the state changes. A phone has no room for that. */}
          {STATES.map((s) => <span key={s} aria-hidden className="invisible col-start-1 row-start-1 h-0 max-sm:hidden">{shortLabel(s, false)}</span>)}
          <span role="status" aria-live="polite" className="col-start-1 row-start-1">{shortLabel(conv.state, conv.hearing)}</span>
        </span>
        <span className="sr-only">. {t.open}</span>
      </a>
      <IconButton label={t.end} keyId="endConversation" onClick={stopConversation} className="rounded-full text-foreground"><PhoneOff aria-hidden className="size-4" /></IconButton>
    </div>
  );
}
