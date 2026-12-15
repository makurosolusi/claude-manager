import { useEffect, useState } from "react";
import { MessageSquareWarning } from "lucide-react";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import {
  bannerOf, deliveredText, enrollDevice, enrollMissing, ENROLL_FALLBACK, failureText, getFeedback, FEEDBACK_POLL_MS, markNoticeSeen, type BannerAction, type FeedbackView,
} from "@/lib/feedback.client.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { settingsHref } from "@/lib/settings.routes.ts";

// The dashboard's feedback banner: it shows only on a computer that has waiting reports and can fix that itself, with one
// button. Once waiting reports went out it shows "X delivered" one time and tells the server the notice was seen.

const BTN = "max-sm:min-h-11 max-sm:w-full";
const ADDRESS_FOCUS = "feedbackUrl";

/** The banner's one button: Enroll runs here; the others open Settings › Feedback. */
function ActionButton({ action, onEnrolled, onFallback, onError }: { action: BannerAction; onEnrolled: () => void; onFallback: () => void; onError: (text: string) => void }) {
  const [busy, setBusy] = useState(false);
  if (action.kind !== "enroll") {
    const href = settingsHref("feedback", action.kind === "address" ? { focus: ADDRESS_FOCUS } : {});
    return <a href={href}className={buttonVariants({ size: "sm", className: BTN })}>{action.label}</a>;
  }
  async function enroll() {
    setBusy(true);
    try {
      await enrollDevice();
      onEnrolled();
    } catch (err) {
      if (enrollMissing(err)) onFallback();
      else onError(failureText(err));
    } finally {
      setBusy(false);
    }
  }
  return <Button type="button" size="sm" className={BTN} disabled={busy} onClick={enroll}>{busy ? "Enrolling…" : action.label}</Button>;
}

/** The banner for a given view; nothing when reports flow or this computer can't fix it. `delivered` is the one-time notice the caller keeps until closed. */
export function FeedbackBannerBar({ view, delivered, onCloseDelivered, onChanged }: { view: Pick<FeedbackView, "queue" | "admin" | "isNode"> | undefined; delivered: number | null; onCloseDelivered: () => void; onChanged?: () => void }) {
  const [oldServer, setOldServer] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const b = bannerOf(view);
  if (!b && delivered === null) return null;
  const action: BannerAction | null = b ? (oldServer ? { kind: "setup", label: "Set up feedback" } : b.action) : null;
  return (
    <div className="flex flex-col gap-2">
      {delivered !== null && <NoticeBar tone="success" onClose={onCloseDelivered}>{deliveredText(delivered)}</NoticeBar>}
      {error && <NoticeBar tone="danger" onClose={() => setError(null)}>{error}</NoticeBar>}
      {b && action && (
        <div role="status" className={`flex flex-col gap-3 rounded-md border px-3 py-2.5 text-sm sm:flex-row sm:items-center ${TONE_CLASSES.warning.badge}`}>
          <MessageSquareWarning aria-hidden className="hidden size-4 shrink-0 sm:block" />
          <p className="min-w-0 flex-1">{oldServer ? ENROLL_FALLBACK : b.text}</p>
          <ActionButton action={action} onEnrolled={() => onChanged?.()} onFallback={() => setOldServer(true)} onError={setError} />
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
  const [tick, setTick] = useState(0);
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
  }, [off, tick]);
  const notice = view?.delivered ?? null;
  useEffect(() => {
    if (!notice) return;
    setDelivered(notice.count);
    markNoticeSeen().catch((err: unknown) => console.warn(`feedback notice seen: ${err instanceof Error ? err.message : String(err)}`));
  }, [notice?.at]);
  return <FeedbackBannerBar view={view} delivered={delivered} onCloseDelivered={() => setDelivered(null)} onChanged={() => setTick((t) => t + 1)} />;
}
