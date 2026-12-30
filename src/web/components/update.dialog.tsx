import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ExternalLink } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { dashboardShellsText } from "@/components/shell.system.tsx";
import { runTitle, UpdateProgress, useUpdate } from "@/components/update.card.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { focusInitial, trapTab } from "@/lib/dialog.focus.ts";
import { FULL_PICTURE } from "@/lib/layers.ts";
import { recorder } from "@/lib/rec.browser.ts";
import { useDashboardPlace } from "@/lib/remote.only.ts";
import { beginUpdate, dismissUpdate, finalNote, keepWorking, loadRun, wentBackByItself, type PageUpdate, type UpdateStore } from "@/lib/update.client.ts";
import { AWAY_MS, justOpened, laterHolds, mayUpdateHere, OWN_DIALOG, ownerBusy, QUIET_MS, readLater, updateDialogState, writeLater, type DialogState } from "@/lib/update.dialog.ts";

const SAY = words(
  {
    here: (v: string) => `Version ${v} is here`, have: (v: string) => `You have ${v}`, all: "Everything that is new",
    safe: (v: string) => `Your chats keep running. If the new version does not work on this computer, it goes back to ${v} by itself. You can also go back any time in Settings › General.`,
    goesOn: "Keep working: this goes on by itself. At the end the page reloads once; your chats keep running and what you typed stays.",
    now: "Update now", later: "Later", keep: "Keep working", goOn: "Continue", details: "Details",
    new: "New", improved: "Improved", fixed: "Fixed",
    failedTitle: "The update did not work", backFailedTitle: "Going back did not work", byHandTitle: "Almost there",
    rolledBack: (to: string, from: string) => `${to} did not work on this computer. You are back on ${from} and nothing was lost. It is not offered here again; the next version will be.`,
    failed: (to: string, from: string) => `The update to ${to} did not happen. You are still on ${from} and nothing was lost.`,
    backRolledBack: (to: string, from: string) => `Going back to ${to} did not work. You are on ${from} again and nothing was lost.`,
    backFailed: (to: string, from: string) => `Going back to ${to} did not happen. You are still on ${from} and nothing was lost.`,
    newVersion: "The new version",
  },
  {
    here: (v) => `Versi ${v} sudah ada`, have: (v) => `Anda memakai ${v}`, all: "Semua yang baru",
    safe: (v) => `Chat Anda tetap berjalan. Kalau versi baru bermasalah di komputer ini, otomatis kembali ke ${v}. Anda juga bisa kembali kapan saja di Settings › General.`,
    goesOn: "Silakan lanjut bekerja: ini berjalan sendiri. Di akhir, halaman dimuat ulang sekali; chat Anda tetap berjalan dan tulisan Anda tidak hilang.",
    now: "Perbarui sekarang", later: "Nanti", keep: "Lanjut bekerja", goOn: "Lanjut", details: "Rincian",
    new: "Baru", improved: "Lebih baik", fixed: "Diperbaiki",
    failedTitle: "Pembaruan tidak berhasil", backFailedTitle: "Gagal kembali ke versi sebelumnya", byHandTitle: "Hampir selesai",
    rolledBack: (to, from) => `${to} tidak berjalan di komputer ini. Anda kembali memakai ${from} dan tidak ada yang hilang. Versi itu tidak ditawarkan lagi di sini; versi berikutnya akan ditawarkan.`,
    failed: (to, from) => `Pembaruan ke ${to} tidak terjadi. Anda masih memakai ${from} dan tidak ada yang hilang.`,
    backRolledBack: (to, from) => `Kembali ke ${to} tidak berhasil. Anda memakai ${from} lagi dan tidak ada yang hilang.`,
    backFailed: (to, from) => `Kembali ke ${to} tidak terjadi. Anda masih memakai ${from} dan tidak ada yang hilang.`,
    newVersion: "Versi baru",
  },
);

const TAG = { new: "default", improved: "outline", fixed: "outline" } as const;
const TICK_MS = 1000;
/** Lets a page that just loaded put back its drafts and focus before the dialog looks. */
const SETTLE_MS = 1000;
const BTN = "focus-ring min-h-11 sm:min-h-9";

export interface DialogActions { onUpdate: () => void; onLater: () => void; onKeep: () => void; onContinue: () => void }

/** The dialog's content for one state; texts from the release are drawn as plain text. */
export function UpdateDialogBody({ state, view, store, titleId, onUpdate, onLater, onKeep, onContinue }: DialogActions & { state: Exclude<DialogState, "none">; view: PageUpdate; store: UpdateStore; titleId: string }) {
  const t = SAY();
  const { run } = store;
  const back = run?.kind === "back";
  let title = t.here(view.latest ?? "");
  let body = null;
  let buttons = null;
  if (state === "offer") {
    body = (
      <>
        <p className="text-muted-foreground">{t.have(view.current)}</p>
        {!!view.notes?.length && (
          <ul className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-2 gap-y-4">
            {view.notes.slice(0, 6).map((n, i) => (
              <li key={i} className="col-span-2 grid grid-cols-subgrid gap-y-0.5">
                <Badge variant={TAG[n.kind]} className="self-start">{t[n.kind]}</Badge>
                <span className="break-words font-medium">{n.title}</span>
                <p className="col-start-2 line-clamp-2 break-words text-muted-foreground">{n.text}</p>
              </li>
            ))}
          </ul>
        )}
        {view.url && <a href={view.url} target="_blank" rel="noreferrer" className="focus-ring inline-flex min-h-11 items-center gap-1 self-start rounded-sm font-medium underline underline-offset-4 sm:min-h-0">{t.all}<ExternalLink aria-hidden className="size-3.5" /></a>}
        <p>{t.safe(view.current)}</p>
        {store.openShells > 0 && <p>{dashboardShellsText(store.openShells)}</p>}
        {store.error && <p role="alert" className="break-words rounded-md bg-tone-danger-bg px-3 py-2 text-tone-danger-fg">{store.error}</p>}
      </>
    );
    buttons = (
      <>
        <Button type="button" variant="ghost" disabled={store.starting} onClick={onLater} className={BTN}>{t.later}</Button>
        <Button type="button" autoFocus data-primary="" busy={store.starting && "tool"} disabled={store.starting} onClick={onUpdate} className={BTN}>{t.now}</Button>
      </>
    );
  } else if (state === "running" && run) {
    title = runTitle(run);
    body = (
      <>
        <UpdateProgress run={run} untitled />
        <p>{t.goesOn}</p>
      </>
    );
    buttons = <Button type="button" autoFocus data-primary="" onClick={onKeep} className={BTN}>{t.keep}</Button>;
  } else if (run) {
    const to = run.to ?? t.newVersion;
    const byHand = run.phase === "done-by-hand";
    const crashed = wentBackByItself(run);
    title = byHand ? t.byHandTitle : back && !crashed ? t.backFailedTitle : t.failedTitle;
    const say = run.phase === "rolled-back" ? (back ? t.backRolledBack : t.rolledBack) : back ? t.backFailed : t.failed;
    // Gone back by itself: the version that did not work is the one left (`from`), and he is on `to`.
    const sentence = byHand ? finalNote(run)?.text : crashed ? t.rolledBack(run.from, to) : say(to, run.from);
    body = (
      <>
        <p className="break-words">{sentence}</p>
        {run.error && (
          <details>
            <summary className="focus-ring min-h-11 cursor-pointer rounded-sm py-3 font-medium sm:min-h-0 sm:py-0">{t.details}</summary>
            <p className="mt-1 break-words text-muted-foreground">{run.error}</p>
          </details>
        )}
      </>
    );
    buttons = <Button type="button" autoFocus data-primary="" onClick={onContinue} className={BTN}>{t.goOn}</Button>;
  }
  return (
    <div className="flex h-dvh flex-col gap-3 p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-sm sm:h-auto sm:max-h-[calc(100dvh-4rem)]">
      <h2 id={titleId} className="shrink-0 break-words text-lg font-semibold">{title}</h2>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto sm:flex-initial">{body}</div>
      <div className="flex shrink-0 flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">{buttons}</div>
    </div>
  );
}

const ANSWER_KEYS: ReadonlySet<string> = new Set(["Enter", " ", "Escape"]);

/** Native `<dialog>` over the whole page: a panel on a computer, the full screen on a phone; Esc asks `onEscape`. Deaf to answers just after `openedAt`. */
export function UpdateSheet(props: Parameters<typeof UpdateDialogBody>[0] & { onEscape: () => void; openedAt: number }) {
  const early = () => justOpened(props.openedAt, Date.now());
  const swallow = (e: { preventDefault(): void; stopPropagation(): void }) => { e.preventDefault(); e.stopPropagation(); };
  const swallowKey = (e: React.KeyboardEvent) => { if (ANSWER_KEYS.has(e.key) && early()) swallow(e); };
  const ref = useRef<HTMLDialogElement>(null);
  // Layout effect: it closes while still in the page, so the browser gives the focus back.
  useLayoutEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (!d.open) d.showModal();
    // Each state brings its own main button; focus goes to it.
    focusInitial(d, d.querySelector<HTMLElement>("[data-primary]"));
    return () => d.close();
  }, [props.state]);
  return (
    <dialog
      ref={ref} {...{ [OWN_DIALOG]: "" }} {...FULL_PICTURE} aria-labelledby={props.titleId}
      onCancel={(e) => { e.preventDefault(); if (!early()) props.onEscape(); }}
      onClickCapture={(e) => { if (early()) swallow(e); }}
      onKeyDownCapture={swallowKey} onKeyUpCapture={swallowKey}
      onKeyDown={(e) => trapTab(e.currentTarget, e)}
      className="m-auto w-[min(40rem,calc(100vw-2rem))] overflow-hidden rounded-lg border border-border bg-card p-0 text-card-foreground shadow-lg backdrop:bg-black/60 max-sm:m-0 max-sm:h-dvh max-sm:max-h-none max-sm:w-full max-sm:max-w-none max-sm:rounded-none max-sm:border-0"
    >
      <UpdateDialogBody {...props} />
    </dialog>
  );
}

/**
 * Offers a new version at each opening (page load, or back after AWAY_MS) once the owner is not busy, follows the run it
 * started, and tells a run that did not work.
 */
export function UpdateDialog() {
  const [opening, setOpening] = useState(0);
  const { view, store } = useUpdate(opening);
  const place = useDashboardPlace();
  const mayAct = mayUpdateHere(place, useWriteMode());
  const [state, setState] = useState<DialogState>("none");
  const armed = useRef(true);
  const quietUntil = useRef(Date.now() + SETTLE_MS);
  const pressedAt = useRef<number | null>(null);
  const openedAt = useRef(0);
  const titleId = useId();

  useEffect(() => {
    let hiddenAt: number | null = null;
    const seen = () => {
      if (document.visibilityState === "hidden") { hiddenAt = Date.now(); return; }
      if (hiddenAt === null || Date.now() - hiddenAt < AWAY_MS) return;
      armed.current = true;
      setOpening((n) => n + 1);
      void loadRun();
    };
    const typed = () => { quietUntil.current = Date.now() + QUIET_MS; };
    const pressed = (e: Event) => { if (e.isTrusted) pressedAt.current = Date.now(); };
    document.addEventListener("visibilitychange", seen);
    window.addEventListener("input", typed, true);
    window.addEventListener("keydown", pressed, true);
    window.addEventListener("pointerdown", pressed, true);
    return () => {
      document.removeEventListener("visibilitychange", seen);
      window.removeEventListener("input", typed, true);
      window.removeEventListener("keydown", pressed, true);
      window.removeEventListener("pointerdown", pressed, true);
    };
  }, []);

  const shown = mayAct ? view : undefined;
  useEffect(() => {
    const look = () => setState((was) => {
      const now = Date.now();
      // What is already on screen is not taken away by the owner being busy.
      if (was === "none" && ownerBusy(document, recorder().snapshot().phase !== "idle", pressedAt.current, now)) quietUntil.current = now + QUIET_MS;
      const later = readLater();
      // "Later" pressed in another tab counts here too: this one does not open by itself when it runs out.
      if (laterHolds(later, shown?.latest, now)) armed.current = false;
      const next = updateDialogState(shown, store, later, was === "none" && now < quietUntil.current, now);
      if (next === "offer" && was === "none" && !armed.current) return "none";
      if (was === "none" && next !== "none") openedAt.current = now;
      return next;
    });
    look();
    const timer = setInterval(look, TICK_MS);
    return () => clearInterval(timer);
  }, [shown, store]);

  const close = () => { armed.current = false; setState("none"); };
  const onLater = () => { if (store.starting) return; if (view?.latest) writeLater(view.latest, Date.now()); close(); };
  const onKeep = () => { keepWorking(); close(); };
  const onContinue = () => { dismissUpdate(); close(); };
  return (
    <>
      {state !== "none" && view && (
        <UpdateSheet
          state={state} view={view} store={store} titleId={titleId} openedAt={openedAt.current}
          onUpdate={() => void beginUpdate({}, true)} onLater={onLater} onKeep={onKeep} onContinue={onContinue}
          onEscape={state === "offer" ? onLater : state === "running" ? onKeep : onContinue}
        />
      )}
    </>
  );
}
