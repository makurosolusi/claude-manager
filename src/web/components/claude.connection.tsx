import { Eye, EyeOff } from "lucide-react";
import { useEffect, useState } from "react";
import type { ConnectionView } from "../../claude/connection.store.ts";
import type { TestResult } from "../../claude/connection.check.ts";
import { Choice } from "@/components/choice.tsx";
import { Async, TAP } from "@/components/claude.ui.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { Input } from "@/components/ui/input.tsx";
import { useApi } from "@/lib/api.client.ts";
import { sendJson } from "@/lib/api.write.ts";
import { claudeError } from "@/lib/claude.api.ts";
import { API_KEY_NOTE, APPLIES_NEW, blocker, draftOf, hostChanged, isDirty, NOTE, payload, savedText, TOKEN_NOTE, urlProblem, type Draft } from "@/lib/claude.connection.ts";

const PATH = "/api/claude/connection";
type Notice = { tone: "success" | "danger"; text: string; reload?: boolean };

/** The form for one loaded view. Controlled by `draft`; saving and testing are the parent's. */
export function ConnectionForm({ view, draft, readOnly, busy, testing, test, onChange, onRemoveToken, onTest }: {
  view: ConnectionView; draft: Draft; readOnly: boolean; busy: boolean; testing: boolean; test: TestResult | null;
  onChange: (d: Draft) => void; onRemoveToken: () => void; onTest: () => void;
}) {
  const [show, setShow] = useState(false);
  const [replace, setReplace] = useState(false);
  const custom = draft.mode === "custom";
  const off = readOnly || busy;
  const problem = urlProblem(draft.baseUrl);
  const changed = hostChanged(view, draft);
  const hasSaved = view.tokenSet && !replace && !changed;
  const canTest = custom && !off && !testing && !blocker(view, draft);
  return (
    <div className="flex flex-col gap-3">
      <fieldset className="grid gap-2 sm:grid-cols-2">
        <legend className="sr-only">Connection</legend>
        <Choice name="connection" checked={!custom} disabled={off} onChange={() => onChange({ ...draft, mode: "account" })} title="Claude account" text="Sign in with your Claude login. Proxy variables (base URL, auth token, headers, Bedrock, Vertex) are ignored." />
        <Choice name="connection" checked={custom} disabled={off} onChange={() => onChange({ ...draft, mode: "custom" })} title="Custom API" text="Use your own Anthropic-compatible endpoint with an auth token." />
      </fieldset>
      {custom && (
        <div className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Base URL</span>
            <Input
              type="url" inputMode="url" autoComplete="off" spellCheck={false} placeholder="https://proxy.example.com" value={draft.baseUrl} disabled={off}
              aria-invalid={problem ? true : undefined} aria-describedby={problem ? "conn-url-problem" : undefined}
              onChange={(e) => onChange({ ...draft, baseUrl: e.target.value })} className="h-11 font-mono sm:h-9"
            />
            {problem && <span id="conn-url-problem" className="text-xs text-tone-danger-fg">{problem}</span>}
          </label>
          <div className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Auth token</span>
            {changed && <span role="note" className="text-xs text-tone-warning-fg">The base URL points at a new host. Enter the token again.</span>}
            {hasSaved ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground">{savedText(view)}</span>
                {!off && <Button size="xs" variant="outline" className={TAP} onClick={() => setReplace(true)}>Replace</Button>}
                {!off && <Button size="xs" variant="outline" className={TAP} onClick={onRemoveToken}>Remove</Button>}
              </div>
            ) : (
              <div className="flex items-center gap-1.5">
                <Input
                  aria-label="Auth token" type={show ? "text" : "password"} autoComplete="new-password" spellCheck={false} value={draft.token} disabled={off}
                  onChange={(e) => onChange({ ...draft, token: e.target.value })} className="h-11 max-w-md font-mono sm:h-9"
                />
                <Button type="button" size="xs" variant="outline" aria-label={show ? "Hide token" : "Show token"} aria-pressed={show} className={`${TAP} max-sm:w-11`} onClick={() => setShow((s) => !s)}>
                  {show ? <EyeOff aria-hidden className="size-4" /> : <Eye aria-hidden className="size-4" />}
                </Button>
                {view.tokenSet && !changed && <Button size="xs" variant="ghost" className={TAP} onClick={() => { setReplace(false); onChange({ ...draft, token: "" }); }}>Cancel</Button>}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" disabled={!canTest} className={TAP} onClick={onTest}>{testing ? "Testing…" : "Test connection"}</Button>
            {test && <span role={test.ok ? "status" : "alert"} className={test.ok ? "text-sm text-tone-success-fg" : "text-sm text-tone-danger-fg"}>{test.message}</span>}
          </div>
        </div>
      )}
      {custom && <p className="text-xs text-muted-foreground">{TOKEN_NOTE}</p>}
      {!custom && view.envApiKey && <p role="note" className="text-xs text-tone-warning-fg">{API_KEY_NOTE}</p>}
      {view.settingsEnv.length > 0 && (
        <p role="note" className="text-xs text-tone-warning-fg">
          Your Claude settings define {view.settingsEnv.join(", ")} under env. Claude Code may apply those over this setting; remove them under Environment below if chats do not use it.
        </p>
      )}
      <p className="text-xs text-muted-foreground">{NOTE}</p>
    </div>
  );
}

/** Connection card of the Claude page: how Claude Code processes started by claude-manager sign in. */
export function ConnectionCard({ readOnly }: { readOnly: boolean }) {
  const [tick, setTick] = useState(0);
  const state = useApi<ConnectionView>(PATH, {}, tick);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<TestResult | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [askRemove, setAskRemove] = useState(false);
  const view = state.data;
  useEffect(() => { if (view) setDraft((d) => d ?? draftOf(view)); }, [view]);
  const reload = () => setTick((t) => t + 1);
  const change = (d: Draft) => { setDraft(d); setTest(null); };
  const save = async (body: Record<string, unknown>, text: string) => {
    setBusy(true);
    try {
      const saved = await sendJson<ConnectionView>("PUT", PATH, body, view!.etag);
      setDraft(draftOf(saved));
      setNotice({ tone: "success", text });
      reload();
    } catch (err) {
      setNotice({ tone: "danger", ...claudeError(err) });
    } finally {
      setBusy(false);
    }
  };
  const runTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      setTest(await sendJson<TestResult>("POST", `${PATH}/test`, { baseUrl: draft!.baseUrl, ...(draft!.token ? { token: draft!.token } : {}) }, view!.etag));
    } catch (err) {
      setTest({ ok: false, message: claudeError(err).text });
    } finally {
      setTesting(false);
    }
  };
  const dirty = view && draft ? isDirty(view, draft) : false;
  const why = view && draft ? blocker(view, draft) : null;
  return (
    <Card>
      <CardHeader><CardTitle>Connection</CardTitle></CardHeader>
      <CardContent className="flex flex-col gap-3">
        {notice && (
          <NoticeBar tone={notice.tone} onClose={() => setNotice(null)}>
            <span className="flex flex-wrap items-center gap-2">
              {notice.text}
              {notice.reload && <Button size="xs" variant="outline" className={TAP} onClick={() => { setNotice(null); setDraft(null); reload(); }}>Reload</Button>}
            </span>
          </NoticeBar>
        )}
        <Async state={state} what="the connection" reload={reload}>
          {(v) => draft && (
            <>
              <ConnectionForm
                view={v} draft={draft} readOnly={readOnly} busy={busy} testing={testing} test={test} onChange={change}
                onRemoveToken={() => setAskRemove(true)} onTest={() => void runTest()}
              />
              {dirty && !readOnly && (
                <div role="group" aria-label="Unsaved changes" className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
                  <span className="mr-auto">{why ?? "Unsaved changes"}</span>
                  <Button size="sm" variant="outline" disabled={busy} className={TAP} onClick={() => { setDraft(draftOf(v)); setTest(null); }}>Discard</Button>
                  <Button size="sm" disabled={busy || why !== null} className={TAP} onClick={() => void save(payload(draft), `Saved. ${APPLIES_NEW}`)}>Save</Button>
                </div>
              )}
              <ConfirmDialog
                open={askRemove} title="Remove the saved token?" body="New chats go back to your Claude account. Chats already running keep what they started with." confirmLabel="Remove token" destructive busy={busy}
                onCancel={() => setAskRemove(false)} onConfirm={() => { setAskRemove(false); void save({ mode: "account", token: null }, "Token removed. New chats use your Claude account."); }}
              />
            </>
          )}
        </Async>
      </CardContent>
    </Card>
  );
}
