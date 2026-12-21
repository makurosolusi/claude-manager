import { useState } from "react";
import type { StatusLineMode } from "../../config/config.store.ts";
import type { StatusLineView } from "../../statusline/statusline.status.ts";
import { Choice } from "@/components/choice.tsx";
import { Async, TAP } from "@/components/claude.ui.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { useApi } from "@/lib/api.client.ts";
import { sendJson } from "@/lib/api.write.ts";
import { claudeError } from "@/lib/claude.api.ts";

const PATH = "/api/statusline";
const CHOICES: { mode: StatusLineMode; title: string; text: string }[] = [
  { mode: "standard", title: "Standard", text: "Model, project, context, limits, workers and what needs you." },
  { mode: "minimal", title: "Minimal", text: "Model, context, sleep and what needs you." },
  { mode: "off", title: "Off", text: "No status line from claude-manager." },
];
const DONE: Record<StatusLineMode, string> = { standard: "Standard status line shown.", minimal: "Minimal status line shown.", off: "Status line off." };

type Notice = { tone: "success" | "danger"; text: string; undo?: StatusLineMode; etag?: string; reload?: boolean };

/** Notice after a save. Undo (set only for a first save) carries the etag that save returned, so a newer change is a 412. */
export function savedNotice(mode: StatusLineMode, etag: string, prev?: StatusLineMode): Notice {
  return prev ? { tone: "success", text: DONE[mode], undo: prev, etag } : { tone: "success", text: "Undone." };
}

/** The card's content for one view; the preview is what the terminal renderer prints. */
export function StatusLineBody({ view, readOnly, busy, onPick }: { view: StatusLineView; readOnly: boolean; busy: boolean; onPick: (m: StatusLineMode) => void }) {
  const off = readOnly || busy || !view.installed;
  return (
    <div className="flex flex-col gap-3">
      <fieldset className="grid gap-2 sm:grid-cols-3 max-sm:[&_label]:min-h-11 max-sm:[&_label]:items-center max-sm:[&_input]:size-6">
        <legend className="sr-only">Status line</legend>
        {CHOICES.map((c) => <Choice key={c.mode} name="statusline" checked={view.mode === c.mode} disabled={off} onChange={() => onPick(c.mode)} title={c.title} text={c.text} />)}
      </fieldset>
      {view.mode !== "off" && (
        <pre aria-label="Preview" className="rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs break-words whitespace-pre-wrap">{view.preview[view.mode].join("\n")}</pre>
      )}
      {view.state === "yours" && (
        <p className="flex flex-wrap items-center gap-x-2 text-sm">
          Your own status line is kept.
          {!readOnly && view.installed && <Button size="sm" variant="outline" disabled={busy} onClick={() => onPick("standard")} className={TAP}>Use ours instead</Button>}
        </p>
      )}
      {!view.installed && <p className="text-sm text-muted-foreground">The status line can't change until claude-manager is installed on this computer. To install it, run <code className="rounded-sm bg-muted px-1 font-mono text-xs">claude-manager install</code> in a terminal.</p>}
      {view.notes.map((n) => <p key={n} role="status" className="text-xs text-tone-warning-fg">{n}</p>)}
    </div>
  );
}

/** Status line card of the Claude page: a choice applies at once and can be undone. */
export function StatusLineCard({ project, readOnly }: { project: string | undefined; readOnly: boolean }) {
  const [tick, setTick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const state = useApi<StatusLineView>(PATH, { project }, tick);
  const reload = () => setTick((t) => t + 1);
  const pick = async (mode: StatusLineMode, etag: string, prev?: StatusLineMode) => {
    setBusy(true);
    try {
      const saved = await sendJson<StatusLineView>("PUT", PATH, { mode }, etag);
      setNotice(savedNotice(mode, saved.etag, prev));
    } catch (err) {
      setNotice({ tone: "danger", ...claudeError(err) });
    } finally {
      setBusy(false);
      reload();
    }
  };
  return (
    <Card>
      <CardHeader><CardTitle>Status line</CardTitle><CardDescription>Shown under Claude Code's prompt. On by default; pick Off to hide it.</CardDescription></CardHeader>
      <CardContent className="flex flex-col gap-3">
        {notice && (
          <NoticeBar tone={notice.tone} onClose={() => setNotice(null)}>
            <span className="flex flex-wrap items-center gap-2">
              {notice.text}
              {notice.undo && notice.etag && <Button size="xs" variant="outline" disabled={busy} className={TAP} onClick={() => void pick(notice.undo!, notice.etag!)}>Undo</Button>}
              {notice.reload && <Button size="xs" variant="outline" className={TAP} onClick={() => { setNotice(null); reload(); }}>Reload</Button>}
            </span>
          </NoticeBar>
        )}
        <Async state={state} what="the status line" reload={reload}>
          {(view) => <StatusLineBody view={view} readOnly={readOnly} busy={busy} onPick={(m) => void pick(m, view.etag, view.mode ?? "off")} />}
        </Async>
      </CardContent>
    </Card>
  );
}
