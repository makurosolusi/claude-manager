import { ROW } from "@/components/workspace.recents.tsx";
import type { Auth } from "@/components/workspace.signin.tsx";
import { SkeletonBar } from "@/components/ui/skeleton.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { settingsHref } from "@/lib/settings.routes.ts";

/** The rail's bottom line for a sign-in state: text, dot tone, and whether a click opens the sign-in sheet (else the Claude page). */
export const CONNECTION_TEXT = "Claude connected · via custom endpoint";
const CONNECTION_TIP = "Claude Code talks to an API endpoint you set instead of your Claude sign-in. Change it in Settings › Claude Code.";
export function authStatus(auth: Pick<Auth, "view" | "err">): { text: string; dot: string; sheet: boolean; tip?: string; checking?: true } {
  const v = auth.view;
  // Unknown opens the sign-in sheet, which reads the status again on open ("Check now").
  if (!v) return auth.err ? { text: "Unknown · Check now", dot: "bg-tone-warning", sheet: true } : { text: "Checking sign-in…", dot: "bg-muted", sheet: false, checking: true };
  if (v.login.state === "waiting") return { text: "Signing in…", dot: "bg-primary motion-safe:animate-pulse", sheet: true };
  if (v.state === "signed-in") return { text: "Signed in to Claude", dot: "bg-tone-success", sheet: false };
  if (v.state === "connection") return { text: CONNECTION_TEXT, dot: "bg-tone-success", sheet: false, tip: CONNECTION_TIP };
  if (v.state === "signed-out") return { text: "Not signed in · Sign in", dot: "bg-tone-warning", sheet: true };
  if (v.state === "missing") return { text: "Claude Code is not installed", dot: "bg-tone-danger", sheet: true };
  return { text: "Unknown · Check now", dot: "bg-tone-warning", sheet: true };
}

/** Whether Claude can answer: a click signs in when it cannot, else opens the Claude connection settings. `compact`: only the dot, the text in a tooltip and the accessible name. */
export function AuthStatus({ auth, onSignIn, compact }: { auth: Pick<Auth, "view" | "err">; onSignIn?: () => void; compact?: boolean }) {
  const s = authStatus(auth);
  const dot = <span aria-hidden className={cn("size-1.5 flex-none rounded-full", s.dot)} />;
  if (compact) {
    const name = s.tip ? `${s.text}. ${s.tip}` : s.text;
    const cls = "inline-flex size-9 flex-none items-center justify-center rounded-md hover:bg-accent focus-ring max-sm:size-11";
    return (
      <Tooltip side="right" content={name}>
        {s.sheet && onSignIn
          ? <button type="button" onClick={onSignIn} aria-label={name} className={cls}>{dot}</button>
          : <a href={settingsHref("claude-code")} aria-label={name} className={cls}>{dot}</a>}
      </Tooltip>
    );
  }
  const body = <>{dot}{s.checking ? <><SkeletonBar className="h-3 w-28" /><span className="sr-only" role="status">{s.text}</span></> : <span className="min-w-0 flex-1 truncate">{s.text}</span>}</>;
  return s.sheet && onSignIn
    ? <button type="button" onClick={onSignIn} className={cn(ROW, "text-xs text-foreground")}>{body}</button>
    : s.tip
      ? <Tooltip side="top" content={s.tip} className="w-full"><a href={settingsHref("claude-code")} aria-label={`${s.text}. ${s.tip}`} className={cn(ROW, "text-xs text-muted-foreground")}>{body}</a></Tooltip>
      : <a href={settingsHref("claude-code")} title="Claude connection settings" className={cn(ROW, "text-xs text-muted-foreground")}>{body}</a>;
}
