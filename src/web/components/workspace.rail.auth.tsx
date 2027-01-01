import { KeyRound } from "lucide-react";
import { words } from "../../lang/lang.ts";
import { ActMark } from "@/components/act.mark.tsx";
import type { LiveTone } from "@/components/live.dot.tsx";
import type { Act } from "@/lib/act.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { ROW } from "@/components/workspace.recents.tsx";
import type { Auth } from "@/components/workspace.signin.tsx";
import { SkeletonBar } from "@/components/ui/skeleton.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { settingsHref } from "@/lib/settings.routes.ts";

const SAY = words(
  {
    connection: "Claude · custom endpoint", tip: "Claude Code talks to an API endpoint you set instead of your Claude sign-in. Change it in Settings › Claude Code.",
    unknown: "Unknown · Check now", checking: "Checking sign-in…", signingIn: "Signing in…", signedIn: "Signed in to Claude", signedOut: "Not signed in · Sign in", missing: "Claude Code is not installed", settings: "Claude connection settings",
  },
  {
    connection: "Claude · endpoint sendiri", tip: "Claude Code memakai endpoint API yang Anda atur, bukan akun Claude Anda. Ubah di Settings › Claude Code.",
    unknown: "Tidak diketahui · Cek", checking: "Memeriksa login…", signingIn: "Sedang masuk…", signedIn: "Sudah masuk ke Claude", signedOut: "Belum masuk · Masuk", missing: "Claude Code belum terpasang", settings: "Pengaturan koneksi Claude",
  },
);
/** The rail's bottom line for a sign-in state: text, icon tone or what is at work,and whether a click opens the sign-in sheet (else the Claude page). */
export const CONNECTION_TEXT = SAY("en").connection;
export function authStatus(auth: Pick<Auth, "view" | "err">): { text: string; tone: LiveTone; act?: Act; sheet: boolean; tip?: string; checking?: true } {
  const v = auth.view;
  // Unknown opens the sign-in sheet, which reads the status again on open ("Check now").
  const t = SAY();
  if (!v) return auth.err ? { text: t.unknown, tone: "warning", sheet: true } : { text: t.checking, tone: "neutral", act: "look", sheet: false, checking: true };
  if (v.login.state === "waiting") return { text: t.signingIn, tone: "info", act: "web", sheet: true };
  if (v.state === "signed-in") return { text: t.signedIn, tone: "success", sheet: false };
  // A setting, not a check: whether that endpoint answers is for the Connection card to say.
  if (v.state === "connection") return { text: t.connection, tone: "neutral", sheet: false, tip: t.tip };
  if (v.state === "signed-out") return { text: t.signedOut, tone: "warning", sheet: true };
  if (v.state === "missing") return { text: t.missing, tone: "danger", sheet: true };
  return { text: t.unknown, tone: "warning", sheet: true };
}

/** Whether Claude can answer: a click signs in when it cannot, else opens the Claude connection settings. `compact`: only the key,the text in a tooltip and the accessible name. */
export function AuthStatus({ auth, onSignIn, compact }: { auth: Pick<Auth, "view" | "err">; onSignIn?: () => void; compact?: boolean }) {
  const s = authStatus(auth);
  const dot = s.act ? <ActMark act={s.act} /> : <KeyRound aria-hidden className={cn("size-3.5 flex-none", TONE_CLASSES[s.tone].text)} />;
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
      : <a href={settingsHref("claude-code")} title={SAY().settings} className={cn(ROW, "text-xs text-muted-foreground")}>{body}</a>;
}
