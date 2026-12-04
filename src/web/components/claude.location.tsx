import { useEffect, useId, useState } from "react";
import type { ClaudeBinView } from "../../server/claude.bin.api.ts";
import { Button } from "@/components/ui/button.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { Input } from "@/components/ui/input.tsx";
import { useApi } from "@/lib/api.client.ts";
import { sendJson } from "@/lib/api.write.ts";
import { claudeError } from "@/lib/claude.api.ts";

// "Claude Code location": where the dashboard found Claude Code, and the owner's custom path when it is not found.
// The full card sits on the Claude page; the compact form sits inside the "not installed" and "not running" cards.

const PATH = "/api/claude/binary";
export const NOT_FOUND_TEXT = "Claude Code not found. Install it, or set its location.";
const SOURCE_TEXT: Record<NonNullable<ClaudeBinView["source"]>, string> = { config: "your custom path", env: "CLAUDE_MANAGER_CLAUDE_BIN", path: "PATH", known: "its install folder" };

/** One line about where Claude Code is, for the card and the tests. */
export function locationText(v: ClaudeBinView): string {
  if (!v.found) return v.custom ? `The custom path ${v.path ?? ""} has no program. Fix it, or reset to find Claude Code automatically.` : NOT_FOUND_TEXT;
  const where = v.path ? `Detected at ${v.path}` : "Detected";
  return `${where}${v.version ? ` · version ${v.version}` : ""} (from ${v.source ? SOURCE_TEXT[v.source] : "PATH"})${v.problem ? `. ${v.problem}` : ""}`;
}

/** The path field with Save; the server runs `<path> --version` before it saves. */
function PathForm({ busy, error, onSave, autoFocus }: { busy: boolean; error: string | null; onSave: (path: string) => void; autoFocus?: boolean }) {
  const [path, setPath] = useState("");
  const id = useId();
  return (
    <form className="flex w-full flex-col gap-1.5 text-left" onSubmit={(e) => { e.preventDefault(); if (path.trim()) onSave(path.trim()); }}>
      <label htmlFor={id} className="text-xs font-medium">Claude Code location</label>
      <div className="flex flex-wrap gap-2">
        <Input id={id} value={path} onChange={(e) => setPath(e.target.value)} placeholder="/Users/you/.local/bin/claude" spellCheck={false} autoFocus={autoFocus} className="min-w-0 flex-[1_1_16rem] font-mono text-sm" aria-invalid={error ? true : undefined} />
        <Button type="submit" disabled={busy || !path.trim()}>{busy ? "Checking…" : "Use this path"}</Button>
      </div>
      <p className="text-xs text-muted-foreground">In Terminal, <code className="font-mono">command -v claude</code> prints it.</p>
      {error && <p role="alert" className="text-xs break-words text-tone-danger-fg">{error}</p>}
    </form>
  );
}

/**
 * Where Claude Code is, with "Use a custom path…" and Reset. `compact`: only when it is not found (the field shows at once)
 * plus Find again; renders nothing once found. `onFound` runs when a save or Find again finds it.
 */
export function ClaudeLocation({ readOnly, compact = false, onFound }: { readOnly: boolean; compact?: boolean; onFound?: () => void }) {
  const [tick, setTick] = useState(0);
  const state = useApi<ClaudeBinView>(PATH, {}, tick);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const v = state.data;
  const found = v?.found ?? false;
  useEffect(() => { if (found && tick > 0) onFound?.(); }, [found, tick]);
  const save = async (path: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await sendJson<ClaudeBinView>("PUT", PATH, { path }, "*");
      setEditing(false);
      setTick((t) => t + 1);
    } catch (err) {
      setError(claudeError(err).text);
    } finally {
      setBusy(false);
    }
  };
  if (!v) return state.error ? <p className="text-xs text-tone-danger-fg">Could not read Claude Code's location: {state.error.message}</p> : null;
  if (compact && v.found) return null;
  const canSet = !readOnly && v.local;
  return (
    <div className="flex w-full flex-col gap-2 text-sm">
      <p className={v.found ? "break-words" : "font-medium break-words"}>{locationText(v)}</p>
      <div className="flex flex-wrap gap-2">
        {!compact && canSet && !editing && v.found && <Button size="sm" variant="outline" onClick={() => setEditing(true)}>Use a custom path…</Button>}
        {canSet && v.custom && <Button size="sm" variant="outline" disabled={busy} onClick={() => void save(null)}>Reset to automatic</Button>}
        {(compact || !v.found) && <Button size="sm" variant="outline" disabled={state.loading} onClick={() => setTick((t) => t + 1)}>Find again</Button>}
      </div>
      {canSet && (editing || compact || !v.found) && <PathForm busy={busy} error={error} onSave={(p) => void save(p)} autoFocus={editing} />}
      {!canSet && !v.found && <p className="text-xs text-muted-foreground">{readOnly ? "This dashboard is read-only. Set it with: claude-manager config set claudePath <path>" : "Set it on the computer that runs claude-manager."}</p>}
    </div>
  );
}

/** The Claude page's card. */
export function ClaudeLocationCard({ readOnly }: { readOnly: boolean }) {
  return (
    <Card>
      <CardHeader><CardTitle>Claude Code location</CardTitle></CardHeader>
      <CardContent><ClaudeLocation readOnly={readOnly} /></CardContent>
    </Card>
  );
}
