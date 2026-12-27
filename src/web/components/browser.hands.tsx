import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { BrowserCursor } from "../../browser/browser.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { answerNote, CHECKING_AFTER_MS, cursorFresh, cursorLabel, cursorSpot, CURSOR_SHOW_MS, deletes, gateQuestion, isPointClick, keptNote, pointedLine, postGate, postPoint, REOPEN_AFTER_MS, refusalSay, SETTLE_MS, type AnswerNote, type CursorSpot } from "@/lib/browser.hands.ts";
import { scalePoint } from "@/lib/browser.view.ts";
import { SELECTED } from "@/lib/selected.style.ts";
import { words } from "../../lang/lang.ts";

// T-857: the manager cursor drawn over the live view (the same arrow and name chip as the dashboard drive cursor,
// drive.layer.tsx), the owner's pointing (Alt-click or the Point toggle) and the Yes/No for a held action.

const SAY = words(
  {
    looking: "Looking at what you pointed at…", unknown: (why: string) => `Could not tell what is there: ${why}`,
    asks: "The manager asks before this step", yes: "Yes", yesDelete: "Yes, delete", no: "No", checking: "Got it. One short check first…",
    gotYes: (agent: string) => `Yes received. ${agent} clicks it now…`, gotNo: "No received. It will not be clicked.",
  },
  {
    looking: "Melihat yang Anda tunjuk…", unknown: (why) => `Tidak bisa mengenali yang ada di sana: ${why}`,
    asks: "Manager bertanya dulu sebelum langkah ini", yes: "Ya", yesDelete: "Ya, hapus", no: "Tidak", checking: "Diterima. Satu pemeriksaan singkat dulu…",
    gotYes: (agent) => `Ya diterima. ${agent} mengkliknya sekarang…`, gotNo: "Baik, tidak diklik.",
  },
);

/** The arrow, its name chip and a ring around the element, at a spot already mapped to the overlay. */
export function ManagerCursorView({ spot, label, by }: { spot: CursorSpot; label: string; by: string }) {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      <div className="absolute rounded-sm outline-2 outline-solid outline-tone-info-fg/70"
        style={{ left: Math.round(spot.ring.left), top: Math.round(spot.ring.top), width: Math.round(spot.ring.width), height: Math.round(spot.ring.height) }} />
      <div data-testid="manager-cursor" className="absolute left-0 top-0 motion-safe:transition-transform motion-safe:duration-300 motion-safe:ease-out"
        style={{ transform: `translate(${Math.round(spot.x)}px, ${Math.round(spot.y)}px)` }}>
        <svg width="18" height="18" viewBox="0 0 18 18" className="text-tone-info-fg drop-shadow"><path d="M1 1l6 15 2-6 6-2z" fill="currentColor" stroke="white" strokeWidth="1" /></svg>
        <span className={`ml-3 inline-block max-w-56 truncate rounded-full px-2 py-0.5 text-xs font-medium ${SELECTED}`}>{label ? `${by}: ${label}` : by}</span>
      </div>
    </div>
  );
}

/** Draws the cursor of the agent's last action while it is fresh; follows the canvas when the view resizes. */
export function CursorLayer({ cursor, by, wrap, canvas, size }: { cursor: BrowserCursor | null | undefined; by: string; wrap: RefObject<HTMLElement | null>; canvas: RefObject<HTMLCanvasElement | null>; size: { w: number; h: number } | null }) {
  const [spot, setSpot] = useState<CursorSpot | null>(null);
  const [, setTick] = useState(0);
  useLayoutEffect(() => {
    const place = () => {
      const w = wrap.current;
      const c = canvas.current;
      setSpot(cursor && w && c ? cursorSpot(cursor, size, c.getBoundingClientRect(), w.getBoundingClientRect()) : null);
    };
    place();
    addEventListener("resize", place);
    return () => removeEventListener("resize", place);
  }, [cursor, size, wrap, canvas]);
  // Hide it once it is stale, without waiting for the next session push.
  useEffect(() => {
    if (!cursor) return;
    const t = setTimeout(() => setTick((n) => n + 1), Math.max(0, cursor.at + CURSOR_SHOW_MS - Date.now()) + 1);
    return () => clearTimeout(t);
  }, [cursor]);
  if (!spot || !cursor || !cursorFresh(cursor, Date.now())) return null;
  return <ManagerCursorView spot={spot} label={cursorLabel(cursor.label)} by={by} />;
}

/**
 * While `on`, an Alt-click (or any click while `pointing`) on the canvas is a pointing, not a click: caught on `wrap` in the
 * capture phase so the page input on the canvas never sees it, mapped to a page point and handed to `onPoint`.
 */
export function usePointClicks(o: { on: boolean; pointing: boolean; wrap: RefObject<HTMLElement | null>; canvas: RefObject<HTMLCanvasElement | null>; size: { w: number; h: number } | null; onPoint: (p: { x: number; y: number }) => void }): void {
  const latest = useRef(o);
  latest.current = o;
  useEffect(() => {
    const w = o.wrap.current;
    if (!o.on || !w) return;
    const swallow = (e: PointerEvent) => {
      const { pointing, canvas, size, onPoint } = latest.current;
      const c = canvas.current;
      if (!c || e.target !== c || !size || !isPointClick(pointing, e)) return;
      e.stopPropagation();
      e.preventDefault();
      if (e.type === "pointerdown") onPoint(scalePoint({ x: e.clientX, y: e.clientY }, c.getBoundingClientRect(), size));
    };
    w.addEventListener("pointerdown", swallow, true);
    w.addEventListener("pointerup", swallow, true);
    return () => {
      w.removeEventListener("pointerdown", swallow, true);
      w.removeEventListener("pointerup", swallow, true);
    };
  }, [o.on, o.wrap]);
}

/**
 * The stage's side of pointing and the gate: sends them and keeps the last result or error to show. `gateAt`: the waiting
 * question's time; `agent`: who acts on the answer, by call name.
 */
export function useHands(id: string, gateAt: number | null, agent: string) {
  const [note, setNote] = useState<string | null>(null);
  // The answer under way; once accepted it keeps its question's buttons off until that question is gone.
  const [sent, setSent] = useState<{ id: string; at: number; allow: boolean; accepted?: boolean } | null>(null);
  // The last question shown here, and from when its buttons listen (at once for the first one).
  const shown = useRef<{ id: string; at: number; from: number } | null>(null);
  useLayoutEffect(() => {
    const last = shown.current;
    if (gateAt === null || (last?.id === id && last.at === gateAt)) return;
    shown.current = { id, at: gateAt, from: last?.id === id ? Date.now() + SETTLE_MS : 0 };
  }, [id, gateAt]);
  const [slow, setSlow] = useState<object | null>(null);
  const [refused, setRefused] = useState<AnswerNote | null>(null);
  const kept = keptNote(refused, id, gateAt);
  if (refused !== kept) setRefused(kept); // dropped for good, so it does not come back with a later question
  if (sent?.accepted && (sent.id !== id || sent.at !== gateAt)) setSent(null);
  useEffect(() => {
    if (!sent) return;
    const t = sent.accepted ? setTimeout(() => setSent(null), REOPEN_AFTER_MS) : setTimeout(() => setSlow(sent), CHECKING_AFTER_MS);
    return () => clearTimeout(t);
  }, [sent]);
  const current = sent && sent.id === id && sent.at === gateAt ? sent : null;
  const progress = current?.accepted ? (current.allow ? SAY().gotYes(agent) : SAY().gotNo) : current && slow === current ? SAY().checking : null;
  // "This is the new one" waits until the new one is on screen.
  const gateNote: AnswerNote | null = current && progress !== null ? { id, at: current.at, text: progress, calm: true } : kept?.calm && kept.at === gateAt ? null : kept;
  const point = (p: { x: number; y: number }) => {
    setNote(SAY().looking);
    postPoint(id, p.x, p.y).then(
      (r) => setNote(pointedLine(r.pointed.text)),
      (err: unknown) => setNote(SAY().unknown(refusalSay(err))),
    );
  };
  const answer = (allow: boolean, at: number) => {
    if (sent || Date.now() < (shown.current?.from ?? 0)) return;
    setSent({ id, at, allow });
    setRefused(null);
    postGate(id, allow, at).then(
      () => setSent({ id, at, allow, accepted: true }),
      (err: unknown) => (setSent(null), setRefused(answerNote(id, at, err))),
    );
  };
  return { note, point, busy: sent !== null, accepted: !!current?.accepted, allowed: !!current?.accepted && current.allow, gateNote, answer };
}

/** "May I click <name>?" with Yes and No, above the live picture so none of the page is covered. `asker`: whose browser asks, by call name. */
export function GatePromptView({ asker, name, at, busy, note, onAnswer }: { asker?: string; name: string; at: number; busy: boolean; note: AnswerNote | null; onAnswer: (allow: boolean, at: number) => void }) {
  const t = SAY();
  return (
    <div role="alertdialog" aria-label={t.asks} className="mx-auto flex w-[min(22rem,90%)] flex-none flex-col gap-2 rounded-md border bg-background p-3 text-sm shadow-lg">
      {asker && <p className="truncate text-xs text-muted-foreground">{asker}</p>}
      <p className="font-medium break-words">{gateQuestion(name)}</p>
      <div className="flex gap-2">
        <Button size="sm" variant={deletes(name) ? "destructive" : "default"} disabled={busy} onClick={() => onAnswer(true, at)}>{deletes(name) ? t.yesDelete : t.yes}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => onAnswer(false, at)}>{t.no}</Button>
      </div>
      {note && <p role={note.calm ? "status" : "alert"} className={`text-xs ${note.calm ? "text-muted-foreground" : "text-tone-danger-fg"}`}>{note.text}</p>}
    </div>
  );
}
