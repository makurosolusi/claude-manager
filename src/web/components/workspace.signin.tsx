import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { CircleAlert, KeyRound, X } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { CopyButton } from "@/components/agent.copy.tsx";
import { focusComposer } from "@/components/workspace.composer.tsx";
import { ConnectingMark, problemCopy, Strip }from "@/components/workspace.states.tsx";
import { words } from "../../lang/lang.ts";
import { ClaudeLocation } from "@/components/claude.location.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { SignInStep, useAuth } from "@/lib/claude.auth.ts";
import { focusInitial } from "@/lib/dialog.focus.ts";
import { settingsHref } from "@/lib/settings.routes.ts";

/** What `useAuth()` returns; the page owns one so the sheet and the rail status agree. */
export type Auth = ReturnType<typeof useAuth>;
/** The Terminal fallback when the browser flow does not finish. */
export const LOGIN_COMMAND = "claude auth login";
const FOCUS = "focus-ring";

const SAY = words(
  {
    title: "Sign in to Claude", ready: "Claude needs your Claude account before it can answer. You sign in in your browser; nothing is typed here.",
    waiting: "Finish signing in in your browser. This updates by itself.", failed: "Sign-in didn't finish", timeout: "Sign-in took too long", terminal: "Try again, or finish in Terminal:",
    local: "Sign in on the computer that runs claude-manager.", refused: "Your custom connection was refused", check: "Check it on the Claude page.",
    close: "Close", noBrowser: "Browser didn't open? Open the sign-in page.", copy: "Copy the command", settings: "Open Claude Code settings", signIn: "Sign in", retry: "Try again", cancel: "Cancel",
    start: "Sign in to Claude to start", first: "Sign in first; your text stays here.", done: "Signed in to Claude.",
    notFound: "Claude Code was not found; your text stays here.",
  },
  {
    title: "Masuk ke Claude", ready: "Claude perlu akun Claude Anda sebelum bisa menjawab. Anda masuk lewat browser; tidak ada yang diketik di sini.",
    waiting: "Selesaikan proses masuk di browser. Halaman ini diperbarui sendiri.", failed: "Proses masuk belum selesai", timeout: "Proses masuk terlalu lama", terminal: "Coba lagi, atau selesaikan di Terminal:",
    local: "Masuk di komputer yang menjalankan claude-manager.", refused: "Koneksi khusus Anda ditolak", check: "Periksa di halaman Claude.",
    close: "Tutup", noBrowser: "Browser tidak terbuka? Buka halaman masuk.", copy: "Salin perintah", settings: "Buka pengaturan Claude Code", signIn: "Masuk", retry: "Coba lagi", cancel: "Tidak jadi",
    start: "Masuk ke Claude untuk mulai", first: "Masuk dulu; teks Anda tetap di sini.", done: "Sudah masuk ke Claude.",
    notFound: "Claude Code tidak ditemukan; teks Anda tetap di sini.",
  },
);

type Shown = Exclude<SignInStep, "done">;
/** Title and body of each step the sheet can show, in the language of the page at the time it is read. */
export const SIGN_IN_COPY: Readonly<Record<Shown, { title: string; body: string }>> = {
  get ready() { return { title: SAY().title, body: SAY().ready }; },
  get waiting() { return { title: SAY().title, body: SAY().waiting }; },
  get failed() { return { title: SAY().failed, body: SAY().terminal }; },
  get timeout() { return { title: SAY().timeout, body: SAY().terminal }; },
  get "local-only"() { return { title: SAY().title, body: SAY().local }; },
  get connection() { return { title: SAY().refused, body: SAY().check }; },
  get missing() { return problemCopy("missing"); },
};

/** The page's sign-in state as the message box's card needs it; `dialogOpen` while the sheet shows the same steps. */
export interface SignInGate { auth: Auth; dialogOpen: boolean }
/** States that need him. Not known yet or unknown does not, nor does `connection`: only token connections are listed, and chats use those. */
const needsSignIn = (gate?: SignInGate): boolean => {
  const state = gate?.auth.view?.state;
  return state === "signed-out" || state === "missing";
};
/** The "sign in first" reason: the card says as much already, so the box repeats it only once there is something to keep. */
export const isSignInFirst = (reason: string | undefined): boolean => reason === SAY().first;
/** Why Send is off, or undefined. `answering` is a chat whose process runs and answers, whatever the status says. */
export const signInReason = (gate?: SignInGate, answering = false): string | undefined => {
  if (answering || !needsSignIn(gate) || gate!.auth.view!.mayAnswer) return undefined;
  return gate!.auth.view!.state === "missing" ? SAY().notFound : SAY().first;
};

/** A "done" step still on screen (a stale "signed in" status, or a sign-in that did not stick) offers Sign in again. */
const shownStep = (step: SignInStep): Shown => (step === "done" ? "ready" : step);
const TAP_LINK = "text-sm underline underline-offset-4 max-sm:inline-flex max-sm:min-h-11 max-sm:items-center";

/** What a step shows besides its words: the sign-in page's link, the Terminal command, where Claude Code is, the settings link. */
function StepExtras({ shown, auth, onSettings }: { shown: Shown; auth: Auth; onSettings?: () => void }) {
  const t = SAY();
  const url = shown === "waiting" ? auth.view?.login.url : null;
  return (
    <>
      {url && <a href={url} target="_blank" rel="noreferrer noopener" className={TAP_LINK}>{t.noBrowser}</a>}
      {(shown === "failed" || shown === "timeout") && (
        <div className="flex w-fit items-center gap-1 rounded-md bg-muted px-2 py-1 text-foreground"><code className="font-mono text-sm">{LOGIN_COMMAND}</code><CopyButton text={LOGIN_COMMAND} label={t.copy} /></div>
      )}
      {shown === "missing" && <ClaudeLocation compact readOnly={false} onFound={() => void auth.refresh()} />}
      {shown === "connection" && <a href={settingsHref("claude-code")} onClick={onSettings} className={TAP_LINK}>{t.settings}</a>}
    </>
  );
}

/** A step's buttons. `onClose` marks the sheet, which also offers Try again beside Sign in, and Close on a dead end. */
function StepButtons({ shown, auth, primary, onClose }: { shown: Shown; auth: Auth; primary?: RefObject<HTMLButtonElement | null>; onClose?: () => void }) {
  const t = SAY();
  const card = onClose ? {} : { size: "sm" as const, className: "max-sm:min-h-11" };
  return (
    <>
      {shown === "ready" && <Button {...card} ref={primary} onClick={() => void auth.signIn()}>{t.signIn}</Button>}
      {(shown === "missing" || (shown === "ready" && onClose)) && <Button {...card} variant="outline" onClick={() => void auth.refresh()}>{t.retry}</Button>}
      {(shown === "failed" || shown === "timeout") && <Button {...card} ref={primary} onClick={() => void auth.signIn()}>{t.retry}</Button>}
      {shown === "waiting" && <Button {...card} variant="outline" onClick={() => void auth.cancel()}>{t.cancel}</Button>}
      {onClose && (shown === "local-only" || shown === "connection") && <Button variant="outline" onClick={onClose}>{t.close}</Button>}
    </>
  );
}

/**
 * The sign-in steps as a card over the message box, while Claude cannot answer. Hidden while the sheet is open (one flow at a time).
 * A finished sign-in removes it, says so and puts the focus in the message box; nothing is sent.
 */
export function SignInCard({ gate }: { gate?: SignInGate }) {
  const blocked = needsSignIn(gate);
  const dialogOpen = gate?.dialogOpen ?? false;
  const state = gate?.auth.view?.state;
  const waited = useRef(false);
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (blocked) { waited.current = true; setDone(false); return; }
    if (!waited.current || dialogOpen || state !== "signed-in") return;
    waited.current = false;
    setDone(true);
    // A tick later: a sheet closing in this same pass hands the focus back to its opener first.
    setTimeout(focusComposer);
  }, [blocked, dialogOpen, state]);
  // Signed in from a terminal instead: the status is read again when he comes back to the page.
  useEffect(() => {
    if (!blocked) return;
    const read = () => void gate!.auth.refresh();
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [blocked]);
  const shown = gate && blocked && !dialogOpen ? shownStep(gate.auth.step) : null;
  const t = SAY();
  return (
    <>
      <p role="status" className="sr-only">{done ? t.done : ""}</p>
      {shown && (
        <Strip tone="info" icon={shown === "waiting" ? ConnectingMark : shown === "ready" ? KeyRound : CircleAlert} action={<StepButtons shown={shown} auth={gate!.auth} />}>
          <span className="block font-medium">{shown === "ready" ? t.start : SIGN_IN_COPY[shown].title}</span>
          {shown !== "ready" && <span className="block">{SIGN_IN_COPY[shown].body}</span>}
          <StepExtras shown={shown} auth={gate!.auth} />
        </Strip>
      )}
    </>
  );
}

interface Props { open: boolean; auth: Auth; onClose: () => void; onDone: () => void }

/** "Sign in to Claude": the browser sign-in as a modal sheet (native `<dialog>`). A finished sign-in closes it and runs `onDone`. */
export function SignInSheet({ open, auth, onClose, onDone }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  const id = useId();
  const { step, refresh } = auth;

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      moved.current = false;
      d.showModal();
      focusInitial(d, primary.current);
      void refresh();
    } else if (!open && d.open) d.close();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    if (step !== "done") moved.current = true;
    else if (moved.current) { onClose(); onDone(); }
  }, [open, step]);

  // "done" only closes a sheet that saw the sign-in finish; one opened on a stale "signed in" status offers Sign in.
  const shown = shownStep(step);
  const c = SIGN_IN_COPY[shown];
  const t = SAY();
  const Icon = shown === "ready" ? KeyRound : CircleAlert;
  return (
    <dialog ref={ref} aria-labelledby={`${id}-t`} aria-describedby={`${id}-b`} onCancel={(e) => { e.preventDefault(); onClose(); }}
      className={`m-auto w-[min(26rem,calc(100vw-2rem))] rounded-xl border border-border bg-card p-6 text-card-foreground shadow-lg backdrop:bg-black/50 ${FOCUS}`}>
      <button type="button" aria-label={t.close} onClick={onClose} className={`absolute top-2 right-2 inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground max-sm:size-11 ${FOCUS}`}>
        <X aria-hidden className="size-4" />
      </button>
      <div className="flex flex-col items-center gap-3 text-center">
        {shown === "waiting" ? <ActMark act="web" size={28} /> : <Icon aria-hidden className="size-7 text-muted-foreground" />}
        <h2 id={`${id}-t`} className="text-base font-semibold">{c.title}</h2>
        <p id={`${id}-b`} role={shown === "waiting" ? "status" : undefined} className="text-sm text-muted-foreground">{c.body}</p>
        <StepExtras shown={shown} auth={auth} onSettings={onClose} />
        <div className="mt-2 flex flex-wrap justify-center gap-2">
          <StepButtons shown={shown} auth={auth} primary={primary} onClose={onClose} />
        </div>
      </div>
    </dialog>
  );
}
