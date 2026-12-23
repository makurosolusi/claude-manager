import { useEffect, useId, useRef } from "react";
import { CircleAlert, KeyRound, LoaderCircle, X } from "lucide-react";
import { CopyButton } from "@/components/agent.copy.tsx";
import { problemCopy } from "@/components/workspace.states.tsx";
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
  },
  {
    title: "Masuk ke Claude", ready: "Claude perlu akun Claude Anda sebelum bisa menjawab. Anda masuk lewat browser; tidak ada yang diketik di sini.",
    waiting: "Selesaikan proses masuk di browser. Halaman ini diperbarui sendiri.", failed: "Proses masuk belum selesai", timeout: "Proses masuk terlalu lama", terminal: "Coba lagi, atau selesaikan di Terminal:",
    local: "Masuk di komputer yang menjalankan claude-manager.", refused: "Koneksi khusus Anda ditolak", check: "Periksa di halaman Claude.",
    close: "Tutup", noBrowser: "Browser tidak terbuka? Buka halaman masuk.", copy: "Salin perintah", settings: "Buka pengaturan Claude Code", signIn: "Masuk", retry: "Coba lagi", cancel: "Tidak jadi",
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

interface Props { open: boolean; auth: Auth; onClose: () => void; onDone: () => void }

/** "Sign in to Claude": the browser sign-in as a modal sheet (native `<dialog>`). A finished sign-in closes it and runs `onDone`. */
export function SignInSheet({ open, auth, onClose, onDone }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  const id = useId();
  const { step, view, refresh, signIn, cancel } = auth;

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
  const shown: Shown = step === "done" ? "ready" : step;
  const c = SIGN_IN_COPY[shown];
  const t = SAY();
  const Icon = shown === "waiting" ? LoaderCircle : shown === "ready" ? KeyRound : CircleAlert;
  const url = shown === "waiting" ? view?.login.url : null;
  return (
    <dialog ref={ref} aria-labelledby={`${id}-t`} aria-describedby={`${id}-b`} onCancel={(e) => { e.preventDefault(); onClose(); }}
      className={`m-auto w-[min(26rem,calc(100vw-2rem))] rounded-xl border border-border bg-card p-6 text-card-foreground shadow-lg backdrop:bg-black/50 ${FOCUS}`}>
      <button type="button" aria-label={t.close} onClick={onClose} className={`absolute top-2 right-2 inline-flex size-8 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground max-sm:size-11 ${FOCUS}`}>
        <X aria-hidden className="size-4" />
      </button>
      <div className="flex flex-col items-center gap-3 text-center">
        <Icon aria-hidden className={`size-7 text-muted-foreground ${shown === "waiting" ? "motion-safe:animate-spin" : ""}`} />
        <h2 id={`${id}-t`} className="text-base font-semibold">{c.title}</h2>
        <p id={`${id}-b`} role={shown === "waiting" ? "status" : undefined} className="text-sm text-muted-foreground">{c.body}</p>
        {url && <a href={url} target="_blank" rel="noreferrer noopener" className="text-sm underline underline-offset-4">{t.noBrowser}</a>}
        {(shown === "failed" || shown === "timeout") && (
          <div className="flex items-center gap-1 rounded-md bg-muted px-2 py-1"><code className="font-mono text-sm">{LOGIN_COMMAND}</code><CopyButton text={LOGIN_COMMAND} label={t.copy} /></div>
        )}
        {shown === "missing" && <ClaudeLocation compact readOnly={false} onFound={() => void refresh()} />}
        {shown === "connection" && <a href={settingsHref("claude-code")} onClick={onClose} className="text-sm underline underline-offset-4">{t.settings}</a>}
        <div className="mt-2 flex flex-wrap justify-center gap-2">
          {shown === "ready" && <Button ref={primary} onClick={() => void signIn()}>{t.signIn}</Button>}
          {(shown === "ready" || shown === "missing") && <Button variant="outline" onClick={() => void refresh()}>{t.retry}</Button>}
          {(shown === "failed" || shown === "timeout") && <Button ref={primary} onClick={() => void signIn()}>{t.retry}</Button>}
          {shown === "waiting" && <Button variant="outline" onClick={() => void cancel()}>{t.cancel}</Button>}
          {(shown === "local-only" || shown === "connection") && <Button variant="outline" onClick={onClose}>{t.close}</Button>}
        </div>
      </div>
    </dialog>
  );
}
