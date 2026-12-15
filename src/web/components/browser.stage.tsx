import { useEffect, useRef, type ClipboardEvent, type KeyboardEvent, type MouseEvent } from "react";
import { X } from "lucide-react";
import { StatusPill } from "@/components/status.pill.tsx";
import { Button } from "@/components/ui/button.tsx";
import { frameSrc } from "@/components/browser.tile.tsx";
import { Z } from "@/lib/layers.ts";
import { handBackText, keyInput, mouseInput, pasteInput, profileLabel, scalePoint, statusOf, wheelInput, type BrowserError, type BrowserSession, type StageInput } from "@/lib/browser.view.ts";
import { useFrame, type BrowserFeed } from "@/lib/use.browser.feed.ts";

/** Pointer moves are sent at most this often; a move per pixel would flood the hub. */
export const MOVE_MS = 50;

/** Esc closes the view only while watching; while driving it belongs to the page, so leave with Hand back or Close. */
export const escCloses = (key: string, driving: boolean): boolean => key === "Escape" && !driving;

export interface BrowserStageProps {
  session: BrowserSession;
  feed: BrowserFeed | null;
  now: number;
  /** The last refusal for this session (a paired device without input rights, a take that lost). */
  error: BrowserError | null;
  onClose: () => void;
}

/** One enlarged session at full rate. While the owner holds control, mouse, wheel, keys and paste on the picture go to the page. Esc closes it while only watching. */
export function BrowserStage({ session: s, feed, now, error, onClose }: BrowserStageProps) {
  const img = useRef<HTMLImageElement>(null);
  const lastMove = useRef(0);
  const frame = useFrame(feed, s.id);
  const mine = s.control === "owner";
  // The stream is the tile's subscription, switched to "stage" while this is open (browser.tile.tsx).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => { if (escCloses(e.key, mine)) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, mine]);

  const send = (event: StageInput | null) => { if (event && mine) feed?.input(s.id, event); };
  const at = (e: MouseEvent) => (img.current && frame ? scalePoint({ x: e.clientX, y: e.clientY }, img.current.getBoundingClientRect(), frame) : null);
  const mouse = (kind: "mousePressed" | "mouseReleased" | "mouseMoved") => (e: MouseEvent) => {
    const p = at(e);
    if (kind === "mouseMoved") {
      if (e.timeStamp - lastMove.current < MOVE_MS) return;
      lastMove.current = e.timeStamp;
    }
    if (p) send(mouseInput(kind, p, e.button, e.detail));
  };
  const key = (kind: "keyDown" | "keyUp") => (e: KeyboardEvent) => {
    const ev = keyInput(kind, e);
    if (!mine || !ev) return;
    e.preventDefault();
    send(ev);
  };
  const countdown = mine ? handBackText(s.handBackAt, now) : null;

  return (
    <div role="dialog" aria-modal="true" aria-label={`${s.owner.agent}'s browser`} className={`fixed inset-0 ${Z.toast} flex flex-col gap-3 bg-black/85 p-4 text-white`}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold">{s.owner.agent}</h2>
        <StatusPill status={statusOf(s)} />
        <span className="text-xs text-white/70">{profileLabel(s)}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-white/70">{s.url}</span>
        {countdown && <span role="status" className="text-xs text-white/80">Hands back to the agent in {countdown}</span>}
        {mine
          ? <Button size="sm" variant="secondary" onClick={() => feed?.control(s.id, false)}>Hand back</Button>
          : <Button size="sm" onClick={() => feed?.control(s.id, true)}>Take over</Button>}
        <Button size="sm" variant="outline" onClick={onClose} className="bg-transparent text-white hover:bg-white/10"><X aria-hidden />Close</Button>
      </div>
      {s.attention && <p role="status" className="text-xs font-medium text-tone-warning-fg">Needs you: {s.attention}{mine ? ". Hand back when you are done; the agent waits for it." : ""}</p>}
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error.error}</p>}
      <div className="flex min-h-0 flex-1 items-center justify-center">
        {frame
          ? <img
              ref={img}
              src={frameSrc(frame.data)}
              alt={`Live view of ${s.url || "the page"}`}
              draggable={false}
              tabIndex={mine ? 0 : -1}
              className={`max-h-full max-w-full select-none rounded-md ${mine ? "cursor-crosshair outline-2 outline-solid outline-tone-warning-fg" : ""}`}
              onMouseDown={mouse("mousePressed")}
              onMouseUp={mouse("mouseReleased")}
              onMouseMove={mouse("mouseMoved")}
              onContextMenu={(e) => mine && e.preventDefault()}
              onWheel={(e) => { const p = at(e); if (p) send(wheelInput(p, e.deltaX, e.deltaY)); }}
              onKeyDown={key("keyDown")}
              onKeyUp={key("keyUp")}
              onPaste={(e: ClipboardEvent) => { e.preventDefault(); send(pasteInput(e.clipboardData.getData("text"))); }}
            />
          : <p className="text-sm text-white/70">Waiting for a picture…</p>}
      </div>
      <p className="text-xs text-white/60">{mine ? "You are driving. Click the picture, then type or paste. Hand back or Close to leave." :"You are watching. Take over to click and type. Esc closes this view."}</p>
    </div>
  );
}
