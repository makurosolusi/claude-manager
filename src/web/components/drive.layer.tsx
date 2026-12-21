import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DriveEvent, DriveResult } from "../../host/drive.types.ts";
import { ShowOfferToast } from "@/components/show.toast.tsx";
import { Toast, ACTION_TOAST_MS } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import { createDriver } from "@/lib/drive.run.ts";
import type { ShowOffer } from "@/lib/show.client.ts";
import { SPOT_SHOW_MS, spotlight } from "@/lib/spotlight.ts";
import { SELECTED } from "@/lib/selected.style.ts";
import { Z } from "@/lib/layers.ts";
import { useManagersSocket } from "@/lib/use.managers.ts";

// T-838: the manager drives this tab. Runs `drive` frames, draws the manager cursor and the action toast (Undo, Stop), Esc cancels,
// and tells the server whether this tab is the one the owner looks at (`dactive`).

/** Same key and default (on) as Track B's drive.pref.ts; only "off" turns it off. */
const PREF_KEY = "cm-manager-drive";
const PREF_OFF = "off";
/** How long the cursor glides to its target (none under prefers-reduced-motion). */
const GLIDE_MS = 300;
/** Wait after a change so the page renders before the snapshot. */
const SETTLE_MS = 150;
const SETTINGS_HREF = "#/settings/general?focus=manager-drive";
/** Where the action toast's bottom edge sits: clear of the chat composer and its Send button at the bottom of the page. */
const NOTE_LIFT = "bottom-24";

const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const prefOn = () => { try { return localStorage.getItem(PREF_KEY) !== PREF_OFF; } catch { return true; } }; // no storage: the default
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
let tempSpot = 0;

type Cursor = { x: number; y: number; by: string };
type Note = { key: number; tone: "info" | "warning"; text: string; undo?: boolean; stopped?: boolean };

/** Mounted once in the app shell. */
export function DriveLayer() {
  const socket = useManagersSocket();
  const [cursor, setCursor] = useState<Cursor | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [offer, setOffer] = useState<ShowOffer | null>(null);
  const by = useRef("Manager");
  const hideCursor = useRef<ReturnType<typeof setTimeout>>(undefined);

  const driver = useMemo(() => createDriver({
    doc: document,
    hash: () => location.hash,
    navigate: (h) => { location.hash = h; },
    back: () => history.back(),
    scrollY: () => scrollY,
    scrollTo: (y) => scrollTo({ top: y, behavior: reduced() ? "auto" : "smooth" }),
    viewportH: () => innerHeight,
    pageH: () => document.documentElement.scrollHeight,
    escape: () => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
    prefOn,
    offer: setOffer,
    settle: () => sleep(SETTLE_MS),
    sleep,
    point: async (el) => {
      el.scrollIntoView?.({ block: "center", behavior: "auto" });
      const r = el.getBoundingClientRect();
      clearTimeout(hideCursor.current);
      setCursor({ x: r.left + r.width / 2, y: r.top + r.height / 2, by: by.current });
      await sleep(reduced() ? 0 : GLIDE_MS);
      // spotlight() rings by spot id; an element without one gets a temporary id for the ring.
      const own = el.getAttribute("data-spot");
      const id = own ?? `cm-drive-${++tempSpot}`;
      if (!own) el.setAttribute("data-spot", id);
      await spotlight(id);
      if (!own) el.removeAttribute("data-spot");
      hideCursor.current = setTimeout(() => setCursor(null), SPOT_SHOW_MS);
    },
  }), []);

  const tell = useCallback((result: DriveResult, who: string, undoable = true) => {
    if (result.ok && result.done) setNote({ key: Date.now(), tone: "info", text: `${who}: ${result.done}`, undo: undoable && result.undoable });
    else if (result.error === "refused") setNote({ key: Date.now(), tone: "warning", text: `${who} needs your click: ${result.detail ?? ""}` });
  }, []);

  useEffect(() => {
    const active = () => socket.sendDrive({ type: "dactive", visible: document.visibilityState === "visible" });
    const offConn = socket.on("connection", (f: { up: boolean }) => { if (f.up) active(); });
    const offDrive = socket.on("drive", (ev: DriveEvent) => {
      if (typeof ev?.id !== "string" || !ev.args) return;
      by.current = typeof ev.by === "string" && ev.by ? ev.by : "Manager";
      const who = by.current;
      void driver.run(ev.args, who).then((result) => {
        socket.sendDrive({ type: "dresult", id: ev.id, result });
        tell(result, who);
      });
    });
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && e.isTrusted) driver.cancel(); }; // our own undo Escape is not trusted
    active();
    addEventListener("focus", active);
    document.addEventListener("visibilitychange", active);
    document.addEventListener("keydown", onKey, true);
    return () => {
      offConn(); offDrive();
      removeEventListener("focus", active);
      document.removeEventListener("visibilitychange", active);
      document.removeEventListener("keydown", onKey, true);
      clearTimeout(hideCursor.current);
    };
  }, [socket, driver, tell]);

  const close = useCallback(() => setNote(null), []);
  const undo = () => { void driver.run({ op: "undo" }, by.current).then((r) => tell(r, by.current, false)); };
  const stop = () => {
    try { localStorage.setItem(PREF_KEY, PREF_OFF); } catch (err) { console.warn(`drive: could not save the off choice: ${(err as Error).message}`); }
    driver.cancel();
    setCursor(null);
    setNote({ key: Date.now(), tone: "info", text: "Managers can no longer drive this dashboard.", stopped: true });
  };

  return (
    <>
      {cursor && <DriveCursor {...cursor} />}
      {/* Bottom-right above the composer (full width on phones), not the shared top-right stack: that one covered page header buttons (Voice's Test). */}
      {note && <div className={`pointer-events-none fixed inset-x-0 ${NOTE_LIFT} h-0 ${Z.toast}`}>
        <Toast key={note.key} tone={note.tone} autoDismissMs={ACTION_TOAST_MS} onClose={close} placement="panel">
          <p>{note.text}</p>
          {note.stopped
            ? <p className="mt-1"><a className="underline" href={SETTINGS_HREF}>Turn it back on in Settings › General</a></p>
            : <div className="mt-2 flex gap-2">
                {note.undo && <Button size="xs" variant="outline" onClick={() => { undo(); close(); }}>Undo</Button>}
                <Button size="xs" variant="outline" onClick={stop}>Stop</Button>
              </div>}
        </Toast>
      </div>}
      {offer && <ShowOfferToast key={offer.id} offer={offer} onClose={() => setOffer(null)} />}
    </>
  );
}

/** The manager's pointer: an arrow and its name chip, gliding to the target (still under prefers-reduced-motion). */
function DriveCursor({ x, y, by }: Cursor) {
  return (
    <div aria-hidden="true" className={`pointer-events-none fixed left-0 top-0 ${Z.toast} motion-safe:transition-transform motion-safe:duration-300 motion-safe:ease-out`}
      style={{ transform: `translate(${Math.round(x)}px, ${Math.round(y)}px)` }}>
      <svg width="18" height="18" viewBox="0 0 18 18" className="text-tone-info-fg drop-shadow"><path d="M1 1l6 15 2-6 6-2z" fill="currentColor" stroke="white" strokeWidth="1" /></svg>
      <span className={`ml-3 inline-block rounded-full border px-2 py-0.5 text-xs font-medium ${SELECTED}`}>{by}</span>
    </div>
  );
}
