import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { CircleAlert, KeyRound, TriangleAlert, WifiOff } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { ClaudeLocation } from "@/components/claude.location.tsx";
import { Button } from "@/components/ui/button.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { isStartCap } from "@/lib/host.words.ts";
import { listManagers, startHost, stop } from "@/lib/managers.client.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import type { Problem } from "@/lib/workspace.model.ts";
import { CHAT_COLUMN } from "@/lib/workspace.layout.ts";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import type { WorkspaceRoot } from "@/lib/workspace.client.ts";
import { announcement, type TurnSignal } from "@/lib/workspace.turn.ts";
import { fmtInt } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    connectingTo: "Connecting to your chat", connecting: "Connecting…", reconnecting: "Reconnecting… your chat is safe.", down: "Claude is not running",
    capped: "It could not be started. Wait a minute, then try again.", stopped: "You stopped it, so it stays off until you start it.", off: "The background service that runs it is off.",
    starting: "Starting…", retry: "Try again", start: "Start Claude", reload: "Reload", terminal: "Start it from a terminal with", details: "Details",
    signedOut: "Claude is not signed in", signedOutBody: "Claude needs your Claude account before it can answer. Sign in, then try again.",
    missing: "Claude Code not found", missingBody: "Install Claude Code on this computer, or set its location below, then try again.", other: "Something went wrong",
    away: "Can't reach the server right now", awayBody: "Trying again by itself.",
    signIn: "Sign in", cap: (max: number) => `You have ${max} chats running`,
    capBody: "Stop one to start another. A stopped chat keeps its conversation and can be reopened from Recents.", chat: "Chat", stopOne: (name?: string | null) => `Stop ${name ?? "chat"}`, stopping: "Stopping…", stop: "Stop",
    gone: "This chat is not available", goneBody: "It may have been removed, or it is open outside the dashboard.", fresh: "Start a new chat",
  },
  {
    connectingTo: "Menyambung ke chat Anda", connecting: "Menyambung…", reconnecting: "Menyambung lagi… chat Anda aman.", down: "Claude tidak berjalan",
    capped: "Tidak bisa dijalankan. Tunggu sebentar, lalu coba lagi.", stopped: "Anda menghentikannya, jadi tetap mati sampai Anda menjalankannya.", off: "Layanan latar yang menjalankannya sedang mati.",
    starting: "Memulai…", retry: "Coba lagi", start: "Jalankan Claude", reload: "Muat ulang", terminal: "Jalankan dari terminal dengan", details: "Rincian",
    signedOut: "Claude belum masuk", signedOutBody: "Claude perlu akun Claude Anda sebelum bisa menjawab. Masuk, lalu coba lagi.",
    missing: "Claude Code tidak ditemukan", missingBody: "Pasang Claude Code di komputer ini, atau isi lokasinya di bawah, lalu coba lagi.", other: "Ada yang salah",
    away: "Server belum bisa dihubungi", awayBody: "Sedang dicoba lagi otomatis.",
    signIn: "Masuk", cap: (max) => `Ada ${fmtInt(max)} chat yang berjalan`,
    capBody: "Hentikan satu untuk memulai yang lain. Chat yang dihentikan tetap menyimpan percakapannya dan bisa dibuka lagi dari Terakhir.", chat: "Chat", stopOne: (name) => `Hentikan ${name ?? "chat"}`, stopping: "Menghentikan…", stop: "Hentikan",
    gone: "Chat ini tidak tersedia", goneBody: "Mungkin sudah dihapus, atau sedang dibuka di luar dashboard.", fresh: "Mulai chat baru",
  },
);

/** Placeholder shaped like a chat while it connects. */
export function ConnectingSkeleton() {
  return (
    <div role="status" aria-busy aria-label={SAY().connectingTo} className={`flex flex-col gap-5 py-6 ${CHAT_COLUMN}`}>
      <div className="ml-auto h-10 w-2/3 animate-pulse rounded-2xl bg-muted" />
      <div className="flex flex-col gap-2"><div className="h-4 w-full animate-pulse rounded bg-muted" /><div className="h-4 w-11/12 animate-pulse rounded bg-muted" /><div className="h-4 w-2/3 animate-pulse rounded bg-muted" /></div>
      <span className="sr-only">{SAY().connecting}</span>
    </div>
  );
}

/** A full-width strip above the composer: tone, icon, text and one optional action. */
export function Strip({ tone, icon: Icon, children, action, role = "status" }: { tone: "warning" | "danger" | "info"; icon: ComponentType<{ className?: string; "aria-hidden"?: boolean }>; children: ReactNode; action?: ReactNode; role?: "status" | "alert" }) {
  return (
    <div role={role} className={cn("flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl px-3 py-2 text-sm", TONE_CLASSES[tone].badge)}>
      <Icon aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0 flex-[1_1_12rem] [overflow-wrap:anywhere]">{children}</span>
      {action}
    </div>
  );
}

/** A message that fills the chat pane. In the middle, so a floating notice at the top right does not lie over it. */
export const PAGE_MESSAGE = "mx-auto flex w-full max-w-[560px] min-h-[70dvh] max-sm:min-h-[90dvh] flex-col items-center justify-center gap-3 px-4 py-6 text-center";

/** A `Strip` icon while something connects. */
export const ConnectingMark = () => <ActMark act="web" size={16} className="text-current" />;

/** The connection dropped; the socket reconnects by itself. One quiet line: nothing for him to do. */
export const ReconnectingStrip = () => (
  <p role="status" className="flex items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
    <ActMark act="web" size={14} className="text-current" />{SAY().reconnecting}
  </p>
);

/** Account usage is close to (or at) its limit. */
export const UsageStrip = ({ text }: { text: string }) => <Strip tone="warning" icon={TriangleAlert}>{text}</Strip>;

/** Starts the background service, then calls `onStarted`. */
export function useStartHost(onStarted: () => void) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const start = async () => {
    setBusy(true);
    setFailure(null);
    try { await startHost(); onStarted(); } catch (e) { setFailure((e as Error).message); } finally { setBusy(false); }
  };
  return { busy, failure, start };
}

/** The host that runs Claude is not running; Start host brings it up and retries. */
export function HostDownCard({ cause, stoppedByOwner, canStart, onStarted }: { cause: string; stoppedByOwner?: boolean; canStart: boolean; onStarted: () => void }) {
  const { busy, failure, start } = useStartHost(onStarted);
  // The host's own text (a socket path, times, exit codes) stays under Details; `capped`: it gave up after several starts.
  const capped = [failure, stoppedByOwner ? null : cause].find((t) => t && isStartCap(t)) ?? null;
  const t = SAY();
  return (
    <div className={PAGE_MESSAGE}>
      <WifiOff aria-hidden className="size-8 text-muted-foreground" />
      <h2 className="text-lg font-medium">{t.down}</h2>
      <p className="text-sm text-muted-foreground">{capped ? t.capped : stoppedByOwner ? t.stopped : t.off}</p>
      {canStart && (
        <div className="flex flex-wrap justify-center gap-2">
          <Button busy={busy && "run"} onClick={() => void start()}>{busy ? t.starting : capped ? t.retry : t.start}</Button>
          <Button variant="outline" onClick={() => location.reload()}>{t.reload}</Button>
        </div>
      )}
      {!canStart && <p className="text-xs text-muted-foreground">{t.terminal} <code className="font-mono">claude-manager run</code>.</p>}
      {(capped || !stoppedByOwner) && (
        <details className="max-w-full text-xs text-muted-foreground">
          <summary className="mx-auto w-fit cursor-pointer max-sm:py-3.5">{t.details}</summary>
          <p className="mt-1 [overflow-wrap:anywhere]">{capped ?? cause}</p>
        </details>
      )}
      {failure && failure !== capped && <p role="alert" className="text-xs text-tone-danger-fg">{failure}</p>}
      {/* Shown only while Claude Code is not found; once it is, the host is started again (unless the owner stopped it). */}
      <ClaudeLocation compact readOnly={!canStart} onFound={canStart && !stoppedByOwner ? () => void start() : undefined} />
    </div>
  );
}

/** Title and body of each problem; the sign-in sheet reuses the `missing` install guidance. */
export const problemCopy = (problem: Problem): { icon: typeof KeyRound; title: string; body: string } => {
  const t = SAY();
  return {
    "signed-out": { icon: KeyRound, title: t.signedOut, body: t.signedOutBody },
    missing: { icon: CircleAlert, title: t.missing, body: t.missingBody },
    other: { icon: TriangleAlert, title: t.other, body: "" },
  }[problem];
};

/** Why a chat could not start or send, in plain words, with Try again; signed out also offers Sign in when `onSignIn` is set. `passing`: the server is away and the caller reads again by itself; `detail` is then only the tooltip. */
export function ProblemCard({ problem, detail, onRetry, onSignIn, readOnly = false, passing = false }: { problem: Problem; detail: string; onRetry: () => void; onSignIn?: () => void; readOnly?: boolean; passing?: boolean }) {
  const away = passing && problem === "other";
  const c = away ? { icon: WifiOff, title: SAY().away, body: SAY().awayBody } : problemCopy(problem);
  const signIn = problem === "signed-out" && onSignIn;
  return (
    <div role="alert" title={away ? detail : undefined} className="mx-auto flex w-full max-w-[560px] flex-col items-center gap-2 rounded-2xl bg-card p-6 text-center">
      <c.icon aria-hidden className="size-6 text-muted-foreground" />
      <h2 className="text-base font-medium">{c.title}</h2>
      <p className="text-sm break-words text-muted-foreground">{c.body || detail}</p>
      <div className="flex flex-wrap justify-center gap-2">
        {signIn && <Button onClick={signIn}>{SAY().signIn}</Button>}
        <Button variant="outline" onClick={onRetry}>{SAY().retry}</Button>
      </div>
      {problem === "missing" && <ClaudeLocation compact readOnly={readOnly} onFound={onRetry} />}
    </div>
  );
}

/** The page's one screen-reader voice for a turn: when it starts, the first "Waiting on N bots", and how it ended. */
export function LiveAnnouncer({ name, signal }: { name: string; signal: TurnSignal }) {
  const before = useRef(signal);
  const waited = useRef(false);
  const [text, setText] = useState("");
  useEffect(() => {
    if (signal.live && !before.current.live) waited.current = false;
    const said = announcement(name, before.current, signal, waited.current);
    // Said while the turn runs on, it was the wait (workspace.turn.ts); told apart by the signals, not by the words.
    if (said) { if (signal.live && before.current.live) waited.current = true; setText(said); }
    before.current = signal;
  }, [signal.live, signal.waiting, signal.outcome]);
  return <p role="status" aria-live="polite" className="sr-only">{text}</p>;
}

/** The manager cap is reached: say so in plain words and let the owner stop a running chat, then try again. */
export function CapCard({ max, onRetry }: { max: number; onRetry: () => void }) {
  const [running, setRunning] = useState<ManagerRow[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    listManagers().then((r) => { if (alive) setRunning(r.managers.filter((m) => m.pid !== null)); }, (e: unknown) => { if (alive) setFailure((e as Error).message); });
    return () => { alive = false; };
  }, []);
  const stopOne = async (m: ManagerRow) => {
    setBusy(m.id);
    setFailure(null);
    try { await stop(m.id); setRunning((l) => l?.filter((x) => x.id !== m.id) ?? null); onRetry(); } catch (e) { setFailure((e as Error).message); } finally { setBusy(null); }
  };
  const t = SAY();
  return (
    <div role="alert" className="mx-auto flex w-full max-w-[560px] flex-col gap-3 rounded-2xl bg-card p-6">
      <h2 className="text-base font-medium">{t.cap(max)}</h2>
      <p className="text-sm text-muted-foreground">{t.capBody}</p>
      <ul className="flex flex-col gap-1.5">
        {running?.map((m) => (
          <li key={m.id} className="flex items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate">{m.name ?? t.chat}</span>
            <Button size="sm" variant="outline" busy={busy === m.id && "run"} disabled={busy !== null} onClick={() => void stopOne(m)} aria-label={t.stopOne(m.name)}>{busy === m.id ? t.stopping : t.stop}</Button>
          </li>
        ))}
      </ul>
      {failure && <p role="alert" className="text-xs text-tone-danger-fg">{failure}</p>}
    </div>
  );
}

/** The chat is gone (removed, or open outside the dashboard): a way to start a new one. */
export function Gone({ root }: { root: WorkspaceRoot | undefined }) {
  return (
    <div className={PAGE_MESSAGE}>
      <h2 className="text-lg font-medium">{SAY().gone}</h2>
      <p className="text-sm text-muted-foreground">{SAY().goneBody}</p>
      <a href={workspaceHref(root?.id)} className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground max-sm:min-h-11">{SAY().fresh}</a>
    </div>
  );
}
