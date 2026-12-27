import { useEffect, useRef, useState } from "react";
import { Crosshair, Power, X } from "lucide-react";
import { GatePromptView, useHands } from "@/components/browser.hands.tsx";
import { cursorWhileAsked } from "@/lib/browser.hands.ts";
import { AddressBar } from "@/components/browser.addressbar.tsx";
import type { NavShortcut } from "@/lib/browser.keys.ts";
import { BrowserCanvas } from "@/components/browser.canvas.tsx";
import { FileChooser } from "@/components/browser.chooser.tsx";
import { DownloadsButton } from "@/components/browser.downloads.tsx";
import { DeviceNote, PermissionPrompt, SitePermissionsButton } from "@/components/browser.permission.tsx";
import { RecordButton, useRecording } from "@/components/browser.record.tsx";
import { BrowserStageMenu } from "@/components/browser.stage.menu.tsx";
import { DialogPrompt } from "@/components/browser.dialog.tsx";
import { TabStrip } from "@/components/browser.tabs.tsx";
import { StatusPill } from "@/components/status.pill.tsx";
import { Button } from "@/components/ui/button.tsx";
import { takeEscape } from "@/lib/escape.ts";
import { Z } from "@/lib/layers.ts";
import { browserName, handBackText, profileLabel, stageMode, startedByText, statusOf, whoOf, type BrowserError, type BrowserSession, type StageMode } from "@/lib/browser.view.ts";
import type { HistoryManager } from "@/components/browser.history.list.tsx";
import type { BrowserFeed } from "@/lib/use.browser.feed.ts";
import { liveCallName } from "@/lib/browser.who.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    handOver: "Hand over", handBack: "Hand back",
    loginHint: (profile: string) => `Log in on the page, then press Done. The login is kept in profile ${profile}.`,
    watching: "You are watching. Take over to click and type.", esc: "Esc closes this view.",
    watchingOnly: "You are watching.", clicking: (agent: string) => `${agent} clicks it now.`,
    waitingYou: "Waiting for you", answerAbove: "Answer the question above.",
    drivingOwn: "You are driving. Click the page, then type or paste. Close browser ends it.",
    driving: (hand: string) => `You are driving. Click the page, then type or paste. ${hand} or Close to leave.`,
    pointTitle: "Click something on the page to show it to the manager (or Alt-click any time)", point: "Point",
    handsBack: (countdown: string) => `Hands back to the agent in ${countdown}`,
    done: "Done", closeBrowser: "Close browser", takeOver: "Take over", endSession: "End session", endTitle: "End this agent's browser session",
    closeView: "Close this view", close: "Close",
    needs: (why: string) => `Needs you: ${why}`, whenDone: (hand: string) => `. ${hand} when you are done; the agent waits for it.`,
    view: (place: string) => `Live view of ${place || "the page"}`, waiting: "Waiting for a picture…", manager: "Manager",
  },
  {
    handOver: "Serahkan", handBack: "Kembalikan",
    loginHint: (profile) => `Login di halaman, lalu tekan Selesai. Login disimpan di profil ${profile}.`,
    watching: "Anda sedang menonton. Ambil alih untuk klik dan mengetik.", esc: "Esc menutup tampilan ini.",
    watchingOnly: "Anda sedang menonton.", clicking: (agent) => `${agent} sedang mengklik.`,
    waitingYou: "Menunggu Anda", answerAbove: "Jawab pertanyaan di atas.",
    drivingOwn: "Anda yang mengendalikan. Klik halaman, lalu ketik atau tempel. Tutup browser mengakhirinya.",
    driving: (hand) => `Anda yang mengendalikan. Klik halaman, lalu ketik atau tempel. ${hand} atau Tutup untuk keluar.`,
    pointTitle: "Klik sesuatu di halaman untuk menunjukkannya ke manager (atau Alt-klik kapan saja)", point: "Tunjuk",
    handsBack: (countdown) => `Kembali ke agent dalam ${countdown}`,
    done: "Selesai", closeBrowser: "Tutup browser", takeOver: "Ambil alih", endSession: "Akhiri sesi", endTitle: "Akhiri sesi browser agent ini",
    closeView: "Tutup tampilan ini", close: "Tutup",
    needs: (why) => `Menunggu Anda: ${why}`, whenDone: (hand) => `. ${hand} kalau sudah selesai; agent menunggunya.`,
    view: (place) => `Tampilan langsung ${place || "halaman"}`, waiting: "Menunggu gambar…", manager: "Manager",
  },
);

/** Esc closes the view only while watching; while driving it belongs to the page, so leave with the buttons. */
export const escCloses = (key: string, driving: boolean): boolean => key === "Escape" && !driving;

/** A refusal of input rights (a paired device without terminal input): the canvas then attaches no input listeners. */
export const inputRefused = (error: BrowserError | null): boolean => error?.status === 403;

/** The line under the picture. */
/** The give-control verb: "Hand over" on the owner's own browser (the agent never had it), "Hand back" on an agent's. */
export const handVerb = (s: Pick<BrowserSession, "startedBy">): string => (s.startedBy === "owner" ? SAY().handOver : SAY().handBack);

/** The line under the picture; `hand` is the give-control verb of this browser. */
export function stageHint(mode: StageMode, driving: boolean, profile: string, hand = SAY().handBack): string {
  const t = SAY();
  if (mode === "login") return t.loginHint(profile);
  if (!driving) return `${t.watching} ${t.esc}`;
  return mode === "own" ? t.drivingOwn : t.driving(hand);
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
  /** Done (login), Close browser (an owner session nobody else uses) or End session (an agent's): ends the session; the page decides whether to ask first. */
  onEnd?: (s: BrowserSession) => void;
  busy?: boolean;
  /** The managers list: the header names the driver by its call name. */
  managers?: readonly HistoryManager[];
}

/** One enlarged session at full rate. While the owner holds control, the page takes mouse, wheel, keys and paste. Esc closes it while only watching. */
export function BrowserStage({ session: s, feed, now, error, onClose, connected, onEnd, busy, managers = [] }: BrowserStageProps) {
  const mine = s.control === "owner";
  // Driving = input really reaches the page; a device without input rights only watches, so Esc still closes for it.
  const driving = mine && !inputRefused(error);
  const mode = stageMode(s);
  const address = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const onShortcut = (k: NavShortcut) => { if (k === "address") address.current?.focus(); else feed?.nav(s.id, k); };
  // The stream is the tile's subscription, switched to "stage" while this is open (browser.tile.tsx).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => { if (escCloses(e.key, driving) && takeEscape(e)) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, driving]);
  const countdown = mine ? handBackText(s.handBackAt, now) : null;
  const call = liveCallName(s, managers);
  const who = whoOf(s, call);
  const [pointing, setPointing] = useState(false);
  const t = SAY();
  const by = call ?? t.manager;
  const asker = s.startedBy === "owner" ? undefined : call;
  const gate = s.ask ? null : (s.gate ?? null);
  const hands = useHands(s.id, s.gate?.at ?? null, by);
  // An accepted answer no longer waits for the owner, though its question may still be on screen.
  const accepted = gate !== null && hands.accepted;
  const waiting = gate !== null && !accepted;
  const recording = useRecording(s.id);
  const watching = mode !== "login" && !driving;
  const togglePointing = () => setPointing((v) => !v);
  const onPoint = (p: { x: number; y: number }) => (setPointing(false), hands.point(p));

  return (
    <div role="dialog" aria-modal="true" aria-label={browserName(s, call)} className={`fixed inset-0 ${Z.toast} flex flex-col gap-3 bg-background p-4 text-foreground max-sm:gap-2 max-sm:p-2`}>
      <div className="flex flex-wrap items-center gap-2">
        {/* Below `sm`: row 1 is name, status, menu and Close and never wraps; everything else is row 2. */}
        <div className="contents max-sm:flex max-sm:min-w-0 max-sm:flex-1 max-sm:basis-0 max-sm:items-center max-sm:gap-2">
          <h2 className="min-w-0 truncate text-sm font-semibold">{who}</h2>
          <StatusPill status={waiting ? { key: "needs_you", label: t.waitingYou, tone: "warning" } : accepted ? statusOf({ ...s, gate: null }) : statusOf(s, now)} />
        </div>
        <span className="text-xs text-muted-foreground max-sm:hidden">{profileLabel(s)}</span>
        <span className="text-xs text-muted-foreground max-sm:hidden">{startedByText(s, call)}</span>
        <span className="min-w-0 flex-1 max-sm:hidden" />
        <div className="contents max-sm:order-last max-sm:flex max-sm:basis-full max-sm:flex-wrap max-sm:items-center max-sm:gap-2 max-sm:empty:hidden">
          {mode !== "login" && <Button size="sm" variant={pointing ? "default" : "outline"} aria-pressed={pointing} onClick={togglePointing} title={t.pointTitle} className="max-sm:hidden"><Crosshair aria-hidden />{t.point}</Button>}
          {mode !== "login" && <RecordButton rec={recording} />}
          <span className="contents max-sm:hidden"><SitePermissionsButton session={s} /></span>
          <DownloadsButton feed={feed} id={s.id} enabled={driving} />
          {countdown && <span role="status" className="text-xs text-muted-foreground">{t.handsBack(countdown)}</span>}
          {mode === "login" && <Button size="sm" disabled={busy} onClick={() => onEnd?.(s)} className="max-sm:order-first max-sm:min-h-11">{t.done}</Button>}
          {mode === "own" && <Button size="sm" variant="secondary" disabled={busy} onClick={() => onEnd?.(s)} className="max-sm:order-first max-sm:min-h-11">{t.closeBrowser}</Button>}
          {mode === "shared" && (mine
            ? <Button size="sm" variant="secondary" onClick={() => feed?.control(s.id, false)} className="max-sm:order-first max-sm:min-h-11">{handVerb(s)}</Button>
            : <Button size="sm" variant={gate ? "outline" : "default"} onClick={() => feed?.control(s.id, true)} className="max-sm:order-first max-sm:min-h-11">{t.takeOver}</Button>)}
          {mode === "shared" && <Button size="sm" variant="outline" disabled={busy} onClick={() => onEnd?.(s)} aria-label={t.endSession} title={t.endTitle} className="max-sm:hidden"><Power aria-hidden />{t.endSession}</Button>}
        </div>
        <BrowserStageMenu
          session={s}
          pointing={pointing}
          onPoint={mode === "login" ? undefined : togglePointing}
          onRecord={mode === "login" ? undefined : (seconds) => void recording.record(seconds)}
          recording={recording.recording !== null}
          onEnd={mode === "shared" ? () => onEnd?.(s) : undefined}
          busy={busy}
        />
        <Button size="sm" variant="outline" onClick={onClose} aria-label={t.closeView} className="max-sm:min-h-11 max-sm:min-w-11"><X aria-hidden /><span className="max-sm:sr-only">{t.close}</span></Button>
      </div>
      <TabStrip feed={feed} id={s.id} enabled={driving} />
      <AddressBar feed={feed} id={s.id} fallbackUrl={s.url} enabled={driving} inputRef={address} />
      <DeviceNote note={s.deviceNote} />
      {s.attention && !s.ask && <p role="status" className="text-xs font-medium text-tone-warning-fg">{t.needs(s.attention)}{mine ? t.whenDone(handVerb(s)) : ""}</p>}
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error.error}</p>}
      {hands.note && <p role="status" className="text-xs text-muted-foreground">{hands.note}</p>}
      {gate && <GatePromptView asker={asker} name={gate.name} at={gate.at} busy={hands.busy} note={hands.gateNote} onAnswer={hands.answer} />}
      <div ref={area} className="relative flex min-h-0 flex-1 items-center justify-center">
        <PermissionPrompt session={s} asker={asker} />
        <DialogPrompt feed={feed} id={s.id} enabled={driving} onClosed={() => area.current?.querySelector("textarea")?.focus({ preventScroll: true })} />
        <FileChooser feed={feed} id={s.id} enabled={driving} />
        <BrowserCanvas
          feed={feed}
          id={s.id}
          connected={connected ?? feed?.connected ?? false}
          input={driving}
          variant="stage"
          className="bg-muted"
          label={t.view(s.url)}
          placeholder={t.waiting}
          onShortcut={onShortcut}
          cursor={cursorWhileAsked(s.cursor, gate?.at ?? null)}
          by={by}
          pointing={pointing}
          onPoint={mode === "login" ? undefined : onPoint}
        />
      </div>
      <p className="text-xs text-muted-foreground max-sm:text-sm">
        {!watching ? stageHint(mode, driving, s.profile, handVerb(s))
          : accepted ? (hands.allowed ? t.clicking(by) : t.watchingOnly)
          : waiting ? t.answerAbove
          : <>{t.watching}<span className="max-sm:hidden"> {t.esc}</span></>}
      </p>
    </div>
  );
}
