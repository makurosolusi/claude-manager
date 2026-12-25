import { useEffect, useState } from "react";
import { MessageSquareWarning } from "lucide-react";
import { buttonVariants } from "@/components/ui/button.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { bannerOf, getFeedback, FEEDBACK_POLL_MS, type FeedbackView } from "@/lib/feedback.client.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { settingsHref } from "@/lib/settings.routes.ts";
import { FEEDBACK_INBOX_SAY } from "@/lib/feedback.inbox.words.ts";

// The dashboard's feedback banner: it shows only when the saved server address can't be used. A missing token, a paused
// server or a server that is down never nags: reports wait in the queue and go out by themselves.

const BTN = "max-sm:min-h-11 max-sm:w-full";

/** The banner for a given view; nothing unless the server address is broken. */
export function FeedbackBannerBar({ view }: { view: Pick<FeedbackView, "queue"> | undefined }) {
  const b = bannerOf(view);
  if (!b) return null;
  return (
    <div role="status" className={`flex flex-col gap-3 rounded-md border px-3 py-2.5 text-sm sm:flex-row sm:items-center ${TONE_CLASSES.warning.badge}`}>
      <MessageSquareWarning aria-hidden className="hidden size-4 shrink-0 sm:block" />
      <div className="min-w-0 flex-1">
        <p>{b.text}</p>
        <p className="mt-1 text-xs">{b.fix}</p>
      </div>
      <a href={settingsHref("feedback")} className={buttonVariants({ size: "sm", className: BTN })}>{FEEDBACK_INBOX_SAY().openSettings}</a>
    </div>
  );
}

/** Self-fetching banner; polls while the tab is visible and stops for good when this dashboard may not read feedback. */
export function FeedbackBanner() {
  const [view, setView] = useState<FeedbackView | undefined>(undefined);
  const [off, setOff] = useState(false);
  useEffect(() => {
    if (off) return;
    const ctrl = new AbortController();
    const load = () => getFeedback(ctrl.signal).then(setView, (err: unknown) => {
      if (ctrl.signal.aborted) return;
      // A remote or read-only dashboard can't read feedback: the banner is for the owner's own computer only.
      console.warn(`feedback banner: ${err instanceof Error ? err.message : String(err)}`);
      setOff(true);
    });
    void load();
    const stop = startVisiblePoll(load, FEEDBACK_POLL_MS);
    return () => { stop(); ctrl.abort(); };
  }, [off]);
  return <FeedbackBannerBar view={view} />;
}
