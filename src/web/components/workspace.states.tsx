import { useEffect, useRef, useState, type ReactNode } from "react";
import { CircleAlert, KeyRound, LoaderCircle, TriangleAlert, WifiOff } from "lucide-react";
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

/** Placeholder shaped like a chat while it connects. */
export function ConnectingSkeleton() {
  return (
    <div role="status" aria-busy aria-label="Connecting to your chat" className={`flex flex-col gap-5 py-6 ${CHAT_COLUMN}`}>
      <div className="ml-auto h-10 w-2/3 animate-pulse rounded-2xl bg-muted" />
      <div className="flex flex-col gap-2"><div className="h-4 w-full animate-pulse rounded bg-muted" /><div className="h-4 w-11/12 animate-pulse rounded bg-muted" /><div className="h-4 w-2/3 animate-pulse rounded bg-muted" /></div>
      <span className="sr-only">Connecting…</span>
    </div>
  );
}

/** A full-width strip above the composer: tone, icon, text and one optional action. */
export function Strip({ tone, icon: Icon, children, action, role = "status" }: { tone: "warning" | "danger" | "info"; icon: typeof TriangleAlert; children: ReactNode; action?: ReactNode; role?: "status" | "alert" }) {
  return (
    <div role={role} className={cn("flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border px-3 py-2 text-sm", TONE_CLASSES[tone].badge)}>
      <Icon aria-hidden className="size-4 shrink-0" />
      <span className="min-w-0 flex-[1_1_12rem] [overflow-wrap:anywhere]">{children}</span>
      {action}
    </div>
  );
}

/** The connection dropped; the socket reconnects by itself. */
export const ReconnectingStrip = () => (
  <Strip tone="warning" icon={LoaderCircle}>Reconnecting… your chat is safe and will catch up.</Strip>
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
  return (
    <div className="mx-auto flex w-full max-w-[560px] flex-col items-center gap-3 px-4 py-16 text-center">
      <WifiOff aria-hidden className="size-8 text-muted-foreground" />
      <h2 className="text-lg font-medium">Claude is not running</h2>
      <p className="text-sm text-muted-foreground">{capped ? "It could not be started. Wait a minute, then try again." : stoppedByOwner ? "You stopped it, so it stays off until you start it." : "The background service that runs it is off."}</p>
      {canStart && (
        <div className="flex flex-wrap justify-center gap-2">
          <Button disabled={busy} onClick={() => void start()}>{busy ? "Starting…" : capped ? "Try again" : "Start Claude"}</Button>
          <Button variant="outline" onClick={() => location.reload()}>Reload</Button>
        </div>
      )}
      {!canStart && <p className="text-xs text-muted-foreground">Start it from a terminal with <code className="font-mono">claude-manager run</code>.</p>}
      {(capped || !stoppedByOwner) && (
        <details className="max-w-full text-xs text-muted-foreground">
          <summary className="mx-auto w-fit cursor-pointer max-sm:py-3.5">Details</summary>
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
export const PROBLEM_COPY: Record<Problem, { icon: typeof KeyRound; title: string; body: string }> = {
  "signed-out": { icon: KeyRound, title: "Claude is not signed in", body: "Claude needs your Claude account before it can answer. Sign in, then try again." },
  missing: { icon: CircleAlert, title: "Claude Code not found", body: "Install Claude Code on this computer, or set its location below, then try again." },
  other: { icon: TriangleAlert, title: "Something went wrong", body: "" },
};

/** Why a chat could not start or send, in plain words, with Try again; signed out also offers Sign in when `onSignIn` is set. */
export function ProblemCard({ problem, detail, onRetry, onSignIn, readOnly = false }: { problem: Problem; detail: string; onRetry: () => void; onSignIn?: () => void; readOnly?: boolean }) {
  const c = PROBLEM_COPY[problem];
  const signIn = problem === "signed-out" && onSignIn;
  return (
    <div role="alert" className="mx-auto flex w-full max-w-[560px] flex-col items-center gap-2 rounded-2xl border bg-card p-6 text-center">
      <c.icon aria-hidden className="size-6 text-muted-foreground" />
      <h2 className="text-base font-medium">{c.title}</h2>
      <p className="text-sm break-words text-muted-foreground">{c.body || detail}</p>
      <div className="flex flex-wrap justify-center gap-2">
        {signIn && <Button onClick={signIn}>Sign in</Button>}
        <Button variant="outline" onClick={onRetry}>Try again</Button>
      </div>
      {problem === "missing" && <ClaudeLocation compact readOnly={readOnly} onFound={onRetry} />}
    </div>
  );
}

/** The process stopped unexpectedly; Resume continues the same conversation. */
export function CrashedStrip({ onResume, busy, readOnly }: { onResume: () => void; busy: boolean; readOnly: boolean }) {
  return (
    <Strip tone="danger" icon={CircleAlert} role="alert" action={readOnly ? undefined : <Button size="sm" variant="outline" disabled={busy} onClick={onResume}>Resume chat</Button>}>
      Claude stopped unexpectedly. Your conversation is saved.
    </Strip>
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
    if (said) { if (said.startsWith("Waiting")) waited.current = true; setText(said); }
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
  return (
    <div role="alert" className="mx-auto flex w-full max-w-[560px] flex-col gap-3 rounded-2xl border bg-card p-6">
      <h2 className="text-base font-medium">You have {max} chats running</h2>
      <p className="text-sm text-muted-foreground">Stop one to start another. A stopped chat keeps its conversation and can be reopened from Recents.</p>
      <ul className="flex flex-col gap-1.5">
        {running?.map((m) => (
          <li key={m.id} className="flex items-center gap-2 text-sm">
            <span className="min-w-0 flex-1 truncate">{m.name ?? "Chat"}</span>
            <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void stopOne(m)} aria-label={`Stop ${m.name ?? "chat"}`}>{busy === m.id ? "Stopping…" : "Stop"}</Button>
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
    <div className="mx-auto flex max-w-[560px] flex-col items-center gap-3 px-4 py-16 text-center">
      <h2 className="text-lg font-medium">This chat is not available</h2>
      <p className="text-sm text-muted-foreground">It may have been removed, or it is open outside the dashboard.</p>
      <a href={workspaceHref(root?.id)} className="inline-flex h-9 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground max-sm:min-h-11">Start a new chat</a>
    </div>
  );
}
