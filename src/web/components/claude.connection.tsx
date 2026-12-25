import { useEffect, useRef, useState, type DragEvent } from "react";
import type { ConnEntryInput, ConnEntryView, ConnectionsView } from "../../claude/connections.types.ts";
import { BackupsDialog } from "@/components/claude.connections.backups.tsx";
import { ConnectionFormDialog, type FormResult } from "@/components/claude.connections.form.tsx";
import { ConnectionHistory } from "@/components/claude.connections.history.tsx";
import { ConnectionRow, type RowDrag } from "@/components/claude.connections.row.tsx";
import { MoveToConnections } from "@/components/claude.env.tsx";
import { Async, TAP } from "@/components/claude.ui.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { FieldHint } from "@/components/field.hint.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import type { ApiState } from "@/lib/api.client.ts";
import { claudeError } from "@/lib/claude.api.ts";
import { SELECTED_BUTTON } from "@/lib/selected.style.ts";
import {
  APPLIES_NEW, bodyOf, CONN_NOTE, dedupeInputs, HELP, hostEnvDetail, hostEnvText, importEnv, importHostEnv, inputsOf, loadConnections, loadHostEnv, type HostEnvFinding, nudge, onlyActive, reorder, restoreBackup, sameAccountNote, saveConnections, switchNow, TERMS_NOTE, testConnection, testText,
} from "@/lib/claude.connection.ts";

/** What the card says when the list can't be read; never the raw status, path or error. */
export const CONNECTIONS_DOWN = "Can't read connections right now; the background service isn't running.";
export function ConnectionsDown({ onRetry }: { onRetry: () => void }) {
  return (
    <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
      {CONNECTIONS_DOWN}
      <Button size="xs" variant="outline" onClick={onRetry} className={TAP}>Retry</Button>
    </p>
  );
}
const HOST_ENV_DOWN = "Couldn't check the background service's environment right now.";
type Notice ={ tone: "success" | "danger"; text: string; reload?: boolean };
type Edit = { entry: ConnEntryView | null } | null;
const EDGE_MID = 0.5;
/** After a save, a connection not yet called is tested by the host (one ping); the card reloads once after this to show it. */
const SELF_TEST_RELOAD_MS = 15_000;

/** Banners above the list: every connection unusable, and settings env values that override the list. */
export function ConnectionBanners({ view, canWrite, busy, onMove, hostEnv = [], hostEnvError = null, onAddHostEnv }: {
  view: ConnectionsView; canWrite: boolean; busy: boolean; onMove: (scope: "user" | "project" | "local") => void;
  hostEnv?: HostEnvFinding[]; hostEnvError?: string | null; onAddHostEnv?: () => void;
}) {
  return (
    <>
      {hostEnv.length > 0 && (
        <p role="note" className="flex flex-wrap items-center gap-2 rounded-md border border-tone-info-border bg-tone-info-bg px-3 py-2 text-sm text-tone-info-fg">
          <span>This computer is signed in with {hostEnv.map(hostEnvText).join(", ")}. Chats do not use it; add it as a connection to use it.</span>
          <details className="w-full text-xs"><summary className="flex min-h-11 cursor-pointer items-center md:min-h-0">Details</summary><p className="break-words">Set in the environment of claude-manager: {hostEnv.map(hostEnvDetail).join(", ")}</p></details>
          {canWrite && onAddHostEnv && <Button size="xs" variant="outline" disabled={busy} className={TAP} onClick={onAddHostEnv}>Use this computer's key</Button>}
        </p>
      )}
      {hostEnvError && <p role="status" className="text-xs text-muted-foreground">{hostEnvError}</p>}
      {view.allUnusable && view.entries.length > 0 && (
        <p role="alert" className="rounded-md border border-tone-danger-border bg-tone-danger-bg px-3 py-2 text-sm text-tone-danger-fg">
          Every connection is exhausted or rejected. Chats wait for the earliest reset, but a message you send still tries one. Recheck an exhausted one or replace a rejected token below to continue now.
        </p>
      )}
      {view.settingsEnv.map((f) => (
        <p key={f.scope} role="note" className="flex flex-wrap items-center gap-2 rounded-md border border-tone-warning-border bg-tone-warning-bg px-3 py-2 text-sm text-tone-warning-fg">
          <span>Your {f.scope} Claude settings set {f.names.join(", ")} under env. That overrides this list, so failover cannot work for chats that read it.</span>
          {canWrite && <MoveToConnections scope={f.scope} busy={busy} onMove={onMove} />}
        </p>
      ))}
      {view.envApiKey && <p role="note" className="text-xs text-tone-warning-fg">ANTHROPIC_API_KEY is set in the environment of claude-manager, so Claude Code may use it instead of this list.</p>}
    </>
  );
}

/** The state of the card: loads the view (page token, no polling), runs each write and refetches. */
function useConnections(cwd: string | undefined) {
  const [tick, setTick] = useState(0);
  const [state, setState] = useState<ApiState<ConnectionsView>>({ data: undefined, error: undefined, loading: true, stale: false });
  useEffect(() => {
    let live = true;
    loadConnections(cwd).then(
      (data) => live && setState({ data, error: undefined, loading: false, stale: false }),
      (e: unknown) => live && setState((s) => ({ data: s.data, error: e instanceof Error ? e : new Error(String(e)), loading: false, stale: false })),
    );
    return () => { live = false; };
  }, [cwd, tick]);
  return { state, reload: () => setTick((t) => t + 1) };
}

/** Connections card of the Claude page: the ordered list of tokens Claude Code uses for chats started here, with failover. */
export function ConnectionCard({ readOnly, cwd }: { readOnly: boolean; cwd?: string }) {
  const { state, reload } = useConnections(cwd);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [edit, setEdit] = useState<Edit>(null);
  const [remove, setRemove] = useState<ConnEntryView | null>(null);
  const [backups, setBackups] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<RowDrag["over"]>(null);
  const [tests, setTests] = useState<Record<string, { ok: boolean; text: string }>>({});
  const view = state.data;
  const saved = useRef(false);
  useEffect(() => {
    if (!saved.current || !view) return;
    saved.current = false;
    if (!view.entries.some((e) => e.connected === null)) return;
    const t = setTimeout(reload, SELF_TEST_RELOAD_MS);
    return () => clearTimeout(t);
  }, [view]);
  const [hostEnv, setHostEnv] = useState<{ found: HostEnvFinding[]; error: string | null }>({ found: [], error: null });
  useEffect(() => {
    let live = true;
    loadHostEnv().then(
      (found) => live && setHostEnv({ found, error: null }),
      (e: unknown) => live && setHostEnv({ found: [], error: HOST_ENV_DOWN }),
    );
    return () => { live = false; };
  }, [state.data?.etag]);

  const run = async (text: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      setNotice({ tone: "success", text });
      reload();
    } catch (err) {
      setNotice({ tone: "danger", ...claudeError(err) });
    } finally {
      setBusy(false);
    }
  };
  const put = (v: ConnectionsView, text: string, change: Parameters<typeof bodyOf>[1], inputs?: ConnEntryInput[]) =>
    run(text, () => saveConnections(inputs ? { ...bodyOf(v, change), entries: inputs } : bodyOf(v, change), v.etag));
  const order = (v: ConnectionsView, id: string, by: -1 | 1) => {
    const cur = inputsOf(v);
    const next = nudge(cur, id, by);
    if (next !== cur) void put(v, "Order saved. " + APPLIES_NEW, { entries: next });
  };

  const drag = (v: ConnectionsView): RowDrag => ({
    dragging, over,
    onStart: (e, id) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", id); setDragging(id); },
    onOver: (e: DragEvent, id) => {
      if (!dragging) return;
      e.preventDefault();
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      setOver({ id, edge: e.clientY < r.top + r.height * EDGE_MID ? "before" : "after" });
    },
    onDrop: (e, id) => {
      e.preventDefault();
      const from = dragging;
      const edge = over?.id === id ? over.edge : "before";
      setDragging(null); setOver(null);
      if (!from) return;
      const cur = inputsOf(v);
      const next = reorder(cur, from, id, edge);
      if (next !== cur) void put(v, "Order saved. " + APPLIES_NEW, { entries: next });
    },
    onEnd: () => { setDragging(null); setOver(null); },
  });

  const save = (v: ConnectionsView, r: FormResult) => {
    const cur = inputsOf(v);
    const entries = r.id ? cur.map((e) => (e.id === r.id ? r : e)) : [...cur, r];
    setEdit(null);
    saved.current = true; // the next view shows whether the host's self-test is still running
    void put(v, r.id ? `Saved ${r.name}. ${APPLIES_NEW}` : `Added ${r.name}. ${APPLIES_NEW}`, {}, entries);
  };
  const test = (v: ConnectionsView, e: ConnEntryView) => void (async () => {
    setBusy(true);
    try {
      const r = await testConnection(e.id, v.etag);
      setTests((t) => ({ ...t, [e.id]: { ok: r.ok, text: testText(r) } }));
    } catch (err) {
      setTests((t) => ({ ...t, [e.id]: { ok: false, text: claudeError(err).text } }));
    } finally {
      setBusy(false);
      reload(); // the call's result is recorded on the entry (an ok one clears its exhausted mark)
    }
  })();
  const dedupe = (v: ConnectionsView, e: ConnEntryView, how: "merge" | "replace") => {
    const { entries, kept, gone } = dedupeInputs(v, e.id, how);
    void put(v, how === "merge" ? `Merged ${e.name} into ${e.duplicateOf!.name}.` : `${e.name} replaced ${e.duplicateOf!.name}.`, { preferred: v.preferred === gone ? kept : v.preferred }, entries);
  };

  const pause = (v: ConnectionsView, e: ConnEntryView) =>
    void put(v, e.paused ? `Resumed ${e.name}. ${APPLIES_NEW}` : `Paused ${e.name}. ${APPLIES_NEW}`, {}, inputsOf(v).map((x) => (x.id === e.id ? { ...x, paused: !e.paused } : x)));

  const canWrite = !readOnly;
  return (
    <Card>
      <CardHeader><CardTitle>Connections</CardTitle></CardHeader>
      <CardContent className="flex flex-col gap-3">
        {notice && (
          <NoticeBar tone={notice.tone} onClose={() => setNotice(null)}>
            <span className="flex flex-wrap items-center gap-2">
              {notice.text}
              {notice.reload && <Button size="xs" variant="outline" className={TAP} onClick={() => { setNotice(null); reload(); }}>Reload</Button>}
            </span>
          </NoticeBar>
        )}
        {state.error && state.data === undefined ? <ConnectionsDown onRetry={reload} /> : <Async state={state} what="the connections" reload={reload}>
          {(v) => (
            <>
              <ConnectionBanners view={v} canWrite={canWrite} busy={busy} onMove={(scope) => void run("Moved to Connections.", () => importEnv(scope, cwd, v.etag))}
                hostEnv={hostEnv.found} hostEnvError={hostEnv.error} onAddHostEnv={() => void run("Added from the host environment.", () => importHostEnv(v.etag))} />
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium">Mode</span>
                <FieldHint label="Auto and Manual" text={HELP.mode} />
                <span role="radiogroup" aria-label="Mode" className="flex gap-1">
                  {(["auto", "manual"] as const).map((m) => (
                    <Button key={m} size="xs" role="radio" aria-checked={v.mode === m} variant="outline" disabled={busy || !canWrite} className={v.mode === m ? `${TAP} ${SELECTED_BUTTON}` : TAP}
                      onClick={() => v.mode !== m && void put(v, `Mode: ${m}. ${APPLIES_NEW}`, { mode: m, preferred: m === "manual" ? v.preferred ?? v.active : null })}>
                      {m === "auto" ? "Auto" : "Manual"}
                    </Button>
                  ))}
                </span>
                <span className="ml-auto flex gap-2">
                  <Button size="xs" variant="outline" className={TAP} onClick={() => setBackups(true)}>Backups</Button>
                  {canWrite && <Button size="xs" disabled={busy} className={TAP} onClick={() => setEdit({ entry: null })}>Add connection</Button>}
                </span>
              </div>
              {v.entries.length === 0 ? (
                <p className="text-sm text-muted-foreground">No connections yet. Chats use your Claude login. Add a proxy token or API key to use it instead.</p>
              ) : (
                <ul aria-label="Connections, in failover order" className="divide-y rounded-md border" onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null); }}>
                  {v.entries.map((e, i) => (
                    <ConnectionRow
                      key={e.id} e={e} usedByKnown={v.usedByKnown} index={i} count={v.entries.length} active={v.active === e.id} manual={v.mode === "manual"} preferred={v.preferred === e.id} canWrite={canWrite} busy={busy}
                      drag={drag(v)} testNote={tests[e.id] ?? null} sameNote={sameAccountNote(v.entries, e.id)}
                      onMove={(by) => order(v, e.id, by)} onPause={() => pause(v, e)} lastActive={onlyActive(v.entries, e.id)}
                      onPrefer={() => void put(v, `${e.name} is preferred. ${APPLIES_NEW}`, { preferred: e.id })}
                      onEdit={() => setEdit({ entry: e })} onRemove={() => setRemove(e)} onTest={() => test(v, e)} onDedupe={(how) => dedupe(v, e, how)} onSwitch={() => void run(`Switched to ${e.name}.`, () => switchNow(e.id, v.etag))}
                    />
                  ))}
                </ul>
              )}
              <ConnectionHistory version={`${v.etag}`} />
              <ConnectionFormDialog open={edit !== null} entry={edit?.entry ?? null} busy={busy} onCancel={() => setEdit(null)} onSave={(r) => save(v, r)} />
              <ConfirmDialog
                open={remove !== null} title={`Remove ${remove?.name ?? "this connection"}?`} destructive busy={busy} confirmLabel="Remove"
                body="Its token is deleted from the list (a backup of the list is kept). Chats using it move to the next healthy connection."
                onCancel={() => setRemove(null)}
                onConfirm={() => { const r = remove; setRemove(null); if (r) void put(v, `Removed ${r.name}.`, { preferred: v.preferred === r.id ? null : v.preferred }, inputsOf(v).filter((x) => x.id !== r.id)); }}
              />
              <BackupsDialog open={backups} busy={busy} onClose={() => setBackups(false)} onRestore={(id) => { setBackups(false); void run("Backup restored.", () => restoreBackup(id, v.etag)); }} />
            </>
          )}
        </Async>}
        <p className="text-xs text-muted-foreground">{CONN_NOTE}</p>
        <p className="text-xs text-muted-foreground">{TERMS_NOTE}</p>
      </CardContent>
    </Card>
  );
}
