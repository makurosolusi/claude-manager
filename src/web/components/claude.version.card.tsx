import { useState, type ReactNode } from "react";
import type { RemoteClaudeResult } from "../../claude/claude.remotes.ts";
import type { ClaudeStatus } from "../../host/claude.version.host.ts";
import { Button } from "@/components/ui/button.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { useApi } from "@/lib/api.client.ts";
import {
  CLAUDE_HOST_DOWN_TEXT, CLAUDE_VERSION_API, checkedText, claudeVersionView, methodText, recheckClaude, updateClaudeOnRemotes, versionLine,
  type ClaudeVersionReply, type ClaudeVersionView,
} from "@/lib/claude.version.client.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { claudeError, etagForScope, patchEnv, useClaude } from "@/lib/claude.api.ts";
import { ENV_PREFIX } from "@/components/claude.settings.control.tsx";
import { useNavPresenceValue } from "@/lib/use.nav.presence.ts";
import type { SettingsView } from "../../server/claude.types.ts";
import { ManagersApiError, updateClaudeCode } from "@/lib/managers.client.ts";
import { canUpdateClaude } from "@/components/manager.session.health.tsx";
import { TAP } from "@/components/claude.ui.tsx";
import { settingsHref } from "@/lib/settings.routes.ts";
import { ClaudeLocation } from "@/components/claude.location.tsx";

// Settings › Claude › "Claude Code version": the binary every chat runs (the host's one resolver), its version against the
// tested-versions table, when it was checked (Re-check), every other install with the one that wins, and the owner's
// update on the remotes over ssh.

const errText = (e: unknown) => (e instanceof ManagersApiError ? e.serverMessage : (e as Error).message);

/** One line about the tested-versions verdict; null when the version is fine. */
export function verdictText(s: ClaudeStatus): { tone: "warning" | "danger"; text: string } | null {
  if (s.error) return { tone: "warning", text: `Could not read the version: ${s.error}` };
  if (!s.rule) return null;
  return { tone: s.rule.level === "error" ? "danger" : "warning", text: s.rule.level === "error" ? `Too old: ${s.rule.why}.` : `Older than the tested ${s.floor}: ${s.rule.why}. Work goes on.` };
}

function Installs({ s }: { s: ClaudeStatus }) {
  if (s.installs.length < 2) return null;
  const used = s.installs.find((i) => i.wins);
  return (
    <div className="flex flex-col gap-1">
      <p className="text-xs font-medium">Every Claude Code on this computer ({s.installs.length})</p>
      <ul className="flex flex-col gap-1 text-xs">
        {s.installs.map((i) => (
          <li key={i.path} className="flex flex-wrap items-center gap-x-2">
            <code className="font-mono [overflow-wrap:anywhere]">{i.path}</code>
            <span>{versionLine(i.version, i.method, "version unknown")}</span>
            {i.wins && <span className="font-medium">used by chats</span>}
          </li>
        ))}
      </ul>
      {used && s.installs.some((i) => !i.wins && i.version && used.version && i.version !== used.version) && (
        <p className="text-xs text-muted-foreground">They report different versions. Keep one: put the folder of the one you update first in PATH, uninstall the other, or choose it under Claude Code location. Nothing is removed for you.</p>
      )}
    </div>
  );
}

function Remotes() {
  const [busy, setBusy] = useState(false);
  const [out, setOut] = useState<{ results: RemoteClaudeResult[] } | { error: string } | null>(null);
  const run = () => {
    setBusy(true);
    updateClaudeOnRemotes().then((r) => setOut(r), (e: unknown) => setOut({ error: errText(e) })).finally(() => setBusy(false));
  };
  return (
    <div className="flex flex-col gap-1.5">
      <div><Button size="sm" variant="outline" disabled={busy} onClick={run}>{busy ? "Updating remotes…" : "Update Claude Code on remotes"}</Button></div>
      {out && "error" in out && <p role="alert" className="text-xs text-tone-danger-fg">{out.error}</p>}
      {out && "results" in out && (out.results.length === 0
        ? <p className="text-xs text-muted-foreground">No remotes are registered.</p>
        : <ul className="flex flex-col gap-0.5 text-xs">{out.results.map((r) => <li key={r.node} className={r.ok ? "" : "text-tone-danger-fg"}><span className="font-medium">{r.node}</span>: {r.message}</li>)}</ul>)}
    </div>
  );
}

/** Env names that turn Claude Code's own updater off. */
export const AUTOUPDATE_OFF_ENV = ["DISABLE_AUTOUPDATER", "DISABLE_UPDATES"] as const;
/** The env name that makes a Homebrew install update itself. */
export const BREW_AUTOUPDATE_ENV = "CLAUDE_CODE_PACKAGE_MANAGER_AUTO_UPDATE";

export interface AutoUpdateInfo { state: "on" | "off" | "manual"; text: string }

/**
 * Whether Claude Code updates itself, from how it was installed and which env names settings define (names only; values
 * never reach the page). Null when there is no install to talk about.
 */
export function autoUpdateInfo(method: ClaudeStatus["method"], envNames: ReadonlySet<string>): AutoUpdateInfo | null {
  if (!method) return null;
  if (AUTOUPDATE_OFF_ENV.some((n) => envNames.has(n))) return { state: "off", text: "Auto-updates: off (turned off in your Claude settings)" };
  if (method === "brew") {
    return envNames.has(BREW_AUTOUPDATE_ENV)
      ? { state: "on", text: "Auto-updates: on (Homebrew, turned on in your Claude settings)" }
      : { state: "manual", text: "Auto-updates: manual (Homebrew installs update with `brew upgrade`)" };
  }
  return { state: "on", text: "Auto-updates: on (Claude Code)" };
}

type BodyProps = {
  view: ClaudeVersionView; busy: boolean; readOnly: boolean; error: string | null; onRecheck: () => void;
  /** Auto-update status line; with `onTurnOn` a manual (Homebrew) install gets a one-click opt-in. */
  auto?: AutoUpdateInfo | null; onTurnOn?: () => void;
  /** "Update now" (this computer only); `updateNote` is the last result. */
  onUpdateNow?: () => void; updating?: boolean; updateNote?: string | null;
  /** The install location control, folded under "Where it is installed" (open when Claude Code is not found). */
  location?: ReactNode;
  /** Extra controls after the details (the remotes update). */
  children?: ReactNode;
};

export const VERSION_TITLE = "Claude Code";
/** Says which app this card is about, so it is not mixed up with claude-manager's own updates under Settings › System. */
export const VERSION_NOTE = "For Claude Code, the assistant every chat runs. claude-manager's own updates are in";
const DETAILS_LABEL = "Where it is installed";

/** The card's reply part: the host-down note, or the version, its verdict, auto-update, Re-check and Update now; the install location (and every install, when there are several) folds under "Where it is installed". */
export function VersionBody({ view, busy, readOnly, error, onRecheck, auto, onTurnOn, onUpdateNow, updating, updateNote, location, children }: BodyProps) {
  if (view.kind === "host-down") return <p className="text-xs text-muted-foreground">{CLAUDE_HOST_DOWN_TEXT}</p>;
  const s = view.status;
  const verdict = verdictText(s);
  return (
    <>
      <p className="break-words">
        {s.path ? <>Version <span className="font-medium">{s.version ?? "unknown"}</span>{methodText(s.method) && <> · {methodText(s.method)}</>}</> : "Claude Code was not found on this computer."}
      </p>
      {verdict && <p className={cn("rounded-md border px-3 py-1.5 text-xs", TONE_CLASSES[verdict.tone].badge)}>{verdict.text}</p>}
      {auto && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span>{auto.text}</span>
          {auto.state === "manual" && onTurnOn && !readOnly && <Button size="sm" variant="outline" disabled={busy} onClick={onTurnOn} className={TAP}>Turn on</Button>}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>{checkedText(s.checkedAt)}</span>
        <Button size="sm" variant="outline" disabled={busy || readOnly} onClick={onRecheck} className={TAP}>{busy ? "Checking…" : "Re-check"}</Button>
        {onUpdateNow && <Button size="sm" variant="outline" disabled={busy || updating} onClick={onUpdateNow} className={TAP}>{updating ? "Updating…" : "Update now"}</Button>}
      </div>
      {updateNote && <p role="status" className="text-xs text-muted-foreground">{updateNote}</p>}
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
      {(s.installs.length >= 2 || location) && (
        <details open={!s.path || undefined} className="min-w-0 text-xs">
          <summary className="flex min-h-11 cursor-pointer items-center md:min-h-0">{DETAILS_LABEL}</summary>
          <div className="mt-2 flex flex-col gap-3">
            {s.installs.length >= 2 && s.path && <p className="break-words">Chats run <code className="font-mono [overflow-wrap:anywhere]">{s.path}</code></p>}
            <Installs s={s} />
            {location}
          </div>
        </details>
      )}
      {children}
    </>
  );
}

/** The Claude page's version card. */
export function ClaudeVersionCard({ readOnly }: { readOnly: boolean }) {
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);
  const [updateNote, setUpdateNote] = useState<string | null>(null);
  const state = useApi<ClaudeVersionReply>(CLAUDE_VERSION_API, {}, tick);
  const settings = useClaude<SettingsView>("/settings", undefined, tick);
  const { remotes } = useNavPresenceValue();
  const view = state.data ? claudeVersionView(state.data) : null;
  const envNames = new Set((settings.data?.effective ?? []).filter((k) => k.source !== null && k.key.startsWith(ENV_PREFIX)).map((k) => k.key.slice(ENV_PREFIX.length)));
  const auto = view?.kind === "status" && settings.data ? autoUpdateInfo(view.status.method, envNames) : null;
  const local = canUpdateClaude(readOnly);
  const recheck = () => {
    setBusy(true);
    setError(null);
    recheckClaude().then(() => setTick((t) => t + 1), (e: unknown) => setError(errText(e))).finally(() => setBusy(false));
  };
  const updateNow = () => {
    setUpdating(true);
    setError(null);
    setUpdateNote(null);
    updateClaudeCode().then((r) => { setUpdateNote(r.message); setTick((t) => t + 1); }, (e: unknown) => setError(errText(e))).finally(() => setUpdating(false));
  };
  const turnOn = () => {
    if (!settings.data) return;
    setBusy(true);
    setError(null);
    patchEnv(undefined, "user", BREW_AUTOUPDATE_ENV, "1", false, etagForScope(settings.data, "user")).then(() => setTick((t) => t + 1), (e: unknown) => setError(claudeError(e).text)).finally(() => setBusy(false));
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>{VERSION_TITLE}</CardTitle>
        <p className="text-xs text-muted-foreground">{VERSION_NOTE} <a href={settingsHref("system")} className="underline max-sm:inline-flex max-sm:min-h-11 max-sm:min-w-11 max-sm:items-center">Settings › System</a>.</p>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        {!view && <p className={state.error ? "text-xs text-tone-danger-fg" : "text-xs text-muted-foreground"}>{state.error ? `Could not read it from the host: ${state.error.message}` : "Reading…"}</p>}
        {view && (
          <VersionBody view={view} busy={busy} readOnly={readOnly} error={error} onRecheck={recheck} auto={auto} onTurnOn={turnOn} onUpdateNow={local ? updateNow : undefined} updating={updating} updateNote={updateNote} location={local || view.kind === "host-down" || !view.status.path ? <ClaudeLocation readOnly={readOnly} /> : undefined}>
            {local && remotes !== false && <Remotes />}
          </VersionBody>
        )}
      </CardContent>
    </Card>
  );
}
