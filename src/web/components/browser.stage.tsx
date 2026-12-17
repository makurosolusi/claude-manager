import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { AddressBar } from "@/components/browser.addressbar.tsx";
import type { NavShortcut } from "@/lib/browser.keys.ts";
import { BrowserCanvas } from "@/components/browser.canvas.tsx";
import { FileChooser } from "@/components/browser.chooser.tsx";
import { DownloadsButton } from "@/components/browser.downloads.tsx";
import { DialogPrompt } from "@/components/browser.dialog.tsx";
import { TabStrip } from "@/components/browser.tabs.tsx";
import { StatusPill } from "@/components/status.pill.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Z } from "@/lib/layers.ts";
import { browserName, handBackText, profileLabel, stageMode, startedByText, statusOf, whoOf, type BrowserError, type BrowserSession, type StageMode } from "@/lib/browser.view.ts";
import type { BrowserFeed } from "@/lib/use.browser.feed.ts";

/** Esc closes the view only while watching; while driving it belongs to the page, so leave with the buttons. */
export const escCloses = (key: string, driving: boolean): boolean => key === "Escape" && !driving;

/** A refusal of input rights (a paired device without terminal input): the canvas then attaches no input listeners. */
export const inputRefused = (error: BrowserError | null): boolean => error?.status === 403;

/** The line under the picture. */
/** The give-control verb: "Hand over" on the owner's own browser (the agent never had it), "Hand back" on an agent's. */
export const handVerb = (s: Pick<BrowserSession, "startedBy">): string => (s.startedBy === "owner" ? "Hand over" : "Hand back");

/** The line under the picture; `hand` is the give-control verb of this browser. */
export function stageHint(mode: StageMode, driving: boolean, profile: string, hand = "Hand back"): string {
  if (mode === "login") return `Log in on the page, then press Done. The login is kept in profile ${profile}.`;
  if (!driving) return "You are watching. Take over to click and type. Esc closes this view.";
  return mode === "own" ? "You are driving. Click the page, then type or paste. Close browser ends it." : `You are driving. Click the page, then type or paste. ${hand} or Close to leave.`;
}

export interface BrowserStageProps {
  session: BrowserSession;
  feed: BrowserFeed | null;
  now: number;
  /** The last refusal for this session (a paired device without input rights, a take that lost). */
  error: BrowserError | null;
  onClose: () => void;
  /** Socket state, for the status chip; defaults to the feed's own. */
  connected?: boolean;
  /** Done (login) or Close browser (an owner session nobody else uses): ends the session. */
  onEnd?: (s: BrowserSession) => void;
  busy?: boolean;
}

/** One enlarged session at full rate. While the owner holds control, the page takes mouse, wheel, keys and paste. Esc closes it while only watching. */
export function BrowserStage({ session: s, feed, now, error, onClose, connected, onEnd, busy }: BrowserStageProps) {
  const mine = s.control === "owner";
  // Driving = input really reaches the page; a device without input rights only watches, so Esc still closes for it.
  const driving = mine && !inputRefused(error);
  const mode = stageMode(s);
  const address = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const onShortcut = (k: NavShortcut) => { if (k === "address") address.current?.focus(); else feed?.nav(s.id, k); };
  // The stream is the tile's subscription, switched to "stage" while this is open (browser.tile.tsx).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => { if (escCloses(e.key, driving)) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, driving]);
  const countdown = mine ? handBackText(s.handBackAt, now) : null;
  const who = whoOf(s);
  const light = "bg-transparent text-white hover:bg-white/10";

  return (
    <div role="dialog" aria-modal="true" aria-label={browserName(s)} className={`fixed inset-0 ${Z.toast} flex flex-col gap-3 bg-black p-4 text-white`}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">{who}</h2>
        <StatusPill status={statusOf(s)} />
        <span className="text-xs text-white/70">{profileLabel(s)}</span>
        <span className="text-xs text-white/70">{startedByText(s)}</span>
        <span className="min-w-0 flex-1" />
        <DownloadsButton feed={feed} id={s.id} enabled={driving} />
        {countdown &&<span role="status" className="text-xs text-white/80">Hands back to the agent in {countdown}</span>}
        {mode === "login" && <Button size="sm" disabled={busy} onClick={() => onEnd?.(s)}>Done</Button>}
        {mode === "own" && <Button size="sm" variant="secondary" disabled={busy} onClick={() => onEnd?.(s)}>Close browser</Button>}
        {mode === "shared" && (mine
          ? <Button size="sm" variant="secondary" onClick={() => feed?.control(s.id, false)}>{handVerb(s)}</Button>
          : <Button size="sm" onClick={() => feed?.control(s.id, true)}>Take over</Button>)}
        <Button size="sm" variant="outline" onClick={onClose} aria-label="Close this view" className={light}><X aria-hidden />Close</Button>
      </div>
      <TabStrip feed={feed} id={s.id} enabled={driving} onDark />
      <AddressBar feed={feed} id={s.id} fallbackUrl={s.url} enabled={driving} inputRef={address} onDark />
      {s.attention && <p role="status" className="text-xs font-medium text-tone-warning-fg">Needs you: {s.attention}{mine ? `. ${handVerb(s)} when you are done; the agent waits for it.` : ""}</p>}
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error.error}</p>}
      <div ref={area} className="relative flex min-h-0 flex-1 items-center justify-center">
        <DialogPrompt feed={feed} id={s.id} enabled={driving} onClosed={() => area.current?.querySelector("textarea")?.focus({ preventScroll: true })} />
        <FileChooser feed={feed} id={s.id} enabled={driving} />
        <BrowserCanvas
          feed={feed}
          id={s.id}
          connected={connected ?? feed?.connected ?? false}
          input={driving}
          variant="stage"
          label={`Live view of ${s.url || "the page"}`}
          placeholder="Waiting for a picture…"
          onShortcut={onShortcut}
        />
      </div>
      <p className="text-xs text-white/60">{stageHint(mode, driving, s.profile, handVerb(s))}</p>
    </div>
  );
}
