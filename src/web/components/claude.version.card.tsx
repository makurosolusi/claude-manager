import { useState } from "react";
import type { RemoteClaudeResult } from "../../claude/claude.remotes.ts";
import type { ClaudeStatus } from "../../host/claude.version.host.ts";
import { Button } from "@/components/ui/button.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { useApi } from "@/lib/api.client.ts";
import {
  CLAUDE_HOST_DOWN_TEXT, CLAUDE_VERSION_API, checkedText, claudeVersionView, methodText, recheckClaude, updateClaudeOnRemotes,
  type ClaudeVersionReply, type ClaudeVersionView,
} from "@/lib/claude.version.client.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { ManagersApiError } from "@/lib/managers.client.ts";
import { canUpdateClaude } from "@/components/manager.session.health.tsx";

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
            <span>{i.version ?? "version unknown"} · {methodText(i.method)}</span>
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

type BodyProps = { view: ClaudeVersionView; busy: boolean; readOnly: boolean; error: string | null; onRecheck: () => void };

/** The card's reply part: the host-down note, or the binary, its verdict, Re-check and the installs. */
export function VersionBody({ view, busy, readOnly, error, onRecheck }: BodyProps) {
  if (view.kind === "host-down") return <p className="text-xs text-muted-foreground">{CLAUDE_HOST_DOWN_TEXT}</p>;
  const s = view.status;
  const verdict = verdictText(s);
  return (
    <>
      <p className="break-words">
        Chats run {s.path ? <code className="font-mono">{s.path}</code> : "no Claude Code (not found)"}
        {s.version && <> · version <span className="font-medium">{s.version}</span></>}
        {s.method && <> · {methodText(s.method)}</>}
      </p>
      {verdict && <p className={cn("rounded-md border px-3 py-1.5 text-xs", TONE_CLASSES[verdict.tone].badge)}>{verdict.text}</p>}
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>{checkedText(s.checkedAt)}</span>
        <Button size="sm" variant="outline" disabled={busy || readOnly} onClick={onRecheck}>{busy ? "Checking…" : "Re-check"}</Button>
      </div>
      {error && <p role="alert" className="text-xs text-tone-danger-fg">{error}</p>}
      <Installs s={s} />
    </>
  );
}

/** The Claude page's version card. */
export function ClaudeVersionCard({ readOnly }: { readOnly: boolean }) {
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const state = useApi<ClaudeVersionReply>(CLAUDE_VERSION_API, {}, tick);
  const view = state.data ? claudeVersionView(state.data) : null;
  const recheck = () => {
    setBusy(true);
    setError(null);
    recheckClaude().then(() => setTick((t) => t + 1), (e: unknown) => setError(errText(e))).finally(() => setBusy(false));
  };
  return (
    <Card>
      <CardHeader><CardTitle>Claude Code version</CardTitle></CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        {!view && <p className={state.error ? "text-xs text-tone-danger-fg" : "text-xs text-muted-foreground"}>{state.error ? `Could not read it from the host: ${state.error.message}` : "Reading…"}</p>}
        {view && <VersionBody view={view} busy={busy} readOnly={readOnly} error={error} onRecheck={recheck} />}
        {canUpdateClaude(readOnly) && <Remotes />}
      </CardContent>
    </Card>
  );
}
