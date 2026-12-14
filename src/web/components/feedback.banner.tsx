import { useEffect, useState } from "react";
import { MessageSquareWarning } from "lucide-react";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { buttonVariants } from "@/components/ui/button.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { bannerOf, deliveredText, getFeedback, FEEDBACK_POLL_MS, markNoticeSeen, type FeedbackView } from "@/lib/feedback.client.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { settingsHref } from "@/lib/settings.routes.ts";

// The dashboard's feedback banner: it stays while reports wait and something blocks them (no token, unknown token, server
// unreachable), with the fix and a button to Settings › Feedback. Once waiting reports went out it shows "X delivered" one
// time and tells the server the notice was seen.

const BTN = "max-sm:min-h-11 max-sm:w-full";

/** The banner for a given view; nothing when reports flow. `delivered` is the one-time notice the caller keeps until closed. */
export function FeedbackBannerBar({ view, delivered, onCloseDelivered }: { view: Pick<FeedbackView, "queue"> | undefined; delivered: number | null; onCloseDelivered: () => void }) {
  const b = bannerOf(view);
  if (!b && delivered === null) return null;
  return (
    <div className="flex flex-col gap-2">
      {delivered !== null && <NoticeBar tone="success" onClose={onCloseDelivered}>{deliveredText(delivered)}</NoticeBar>}
      {b && (
        <div role="status" className={`flex flex-col gap-3 rounded-md border px-3 py-2.5 text-sm sm:flex-row sm:items-center ${TONE_CLASSES.warning.badge}`}>
          <MessageSquareWarning aria-hidden className="hidden size-4 shrink-0 sm:block" />
          <div className="min-w-0 flex-1">
            <p>{b.text}</p>
            <p className="mt-1 text-xs">{b.fix}</p>
          </div>
          <a href={settingsHref("feedback")} className={buttonVariants({ size: "sm", className: BTN })}>Open Feedback settings</a>
        </div>
      )}
    </div>
  );
}

/** Self-fetching banner; polls while the tab is visible and stops for good when this dashboard may not read feedback. */
export function FeedbackBanner() {
  const [view, setView] = useState<FeedbackView | undefined>(undefined);
  const [delivered, setDelivered] = useState<number | null>(null);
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
  const notice = view?.delivered ?? null;
  useEffect(() => {
    if (!notice) return;
    setDelivered(notice.count);
    markNoticeSeen().catch((err: unknown) => console.warn(`feedback notice seen: ${err instanceof Error ? err.message : String(err)}`));
  }, [notice?.at]);
  return <FeedbackBannerBar view={view} delivered={delivered} onCloseDelivered={() => setDelivered(null)} />;
}
