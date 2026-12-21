import { TriangleAlert, Volume2, X } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import { IDLE_OFF_TEXT, NO_KEY_TEXT, useVoiceReplies, VOICE_KEY_HREF, type RepliesView } from "@/lib/voice.replies.ts";

// Chat header chip for "voice replies". On: click turns it off. On without a speech key: a warning that opens the key field in Settings.
// Off after a quiet stretch: a short note the owner can close. Off otherwise, or a host that does not know it: nothing.

const BASE = "inline-flex h-8 items-center gap-1 rounded-md px-2 text-[13px] outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11 max-sm:min-w-11 max-sm:justify-center";
const CALM = "text-muted-foreground hover:bg-accent hover:text-accent-foreground";
const WARN = "text-tone-warning-fg hover:bg-accent";

/** The chip for one state; separate from the hook so it renders without a socket. */
export function VoiceRepliesChipView({ view, onTurnOff, onDismiss }: { view: RepliesView | null; onTurnOff: () => void; onDismiss: () => void }) {
  if (!view) return null;
  if (view.on && !view.ready) {
    return (
      <a href={VOICE_KEY_HREF} title={view.why ?? NO_KEY_TEXT} className={cn(BASE, WARN)}>
        <TriangleAlert aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate max-sm:sr-only">{NO_KEY_TEXT}</span>
      </a>
    );
  }
  if (view.on) {
    return (
      <button type="button" onClick={onTurnOff} aria-label="Voice replies are on. Turn off" title="Voice replies are on. Click to turn off" className={cn(BASE, CALM)}>
        <Volume2 aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate max-sm:sr-only">Voice replies</span>
      </button>
    );
  }
  if (!view.idle) return null;
  return (
    <span role="status" className={cn(BASE, "gap-1.5 text-muted-foreground")}>
      <span className="truncate max-sm:whitespace-normal">{IDLE_OFF_TEXT}</span>
      <button type="button" onClick={onDismiss} aria-label="Close this note" className="inline-flex size-6 items-center justify-center rounded hover:bg-accent max-sm:size-11">
        <X aria-hidden className="size-3.5" />
      </button>
    </span>
  );
}

export function VoiceRepliesChip({ managerId }: { managerId: string | undefined }) {
  const { view, turnOff, dismiss } = useVoiceReplies(managerId);
  return <VoiceRepliesChipView view={view} onTurnOff={turnOff} onDismiss={dismiss} />;
}
