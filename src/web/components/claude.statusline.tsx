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
import { words } from "../../lang/lang.ts";

const PATH = "/api/statusline";
const MODES: readonly StatusLineMode[] = ["standard", "minimal", "off"];
const SAY = words(
  {
    choice: {
      standard: { title: "Standard", text: "Model, project, context, limits, helpers and what needs you." },
      minimal: { title: "Minimal", text: "Model, context, sleep and what needs you." },
      off: { title: "Off", text: "No status line from claude-manager." },
    },
    done: { standard: "Standard status line shown.", minimal: "Minimal status line shown.", off: "Status line off." },
    undone: "Undone.", title: "Status line", preview: "Preview", yours: "Your own status line is kept.", useOurs: "Use ours instead",
    notInstalled: "The status line can't change until claude-manager is installed on this computer. To install it, run",
    inTerminal: "in a terminal.",
    description: "Shown under Claude Code's prompt. On by default; pick Off to hide it.",
    undo: "Undo", reload: "Reload", what: "the status line",
  },
  {
    choice: {
      standard: { title: "Standar", text: "Model, proyek, konteks, limit, helper, dan yang Menunggu Anda." },
      minimal: { title: "Minimal", text: "Model, konteks, mode tidur, dan yang Menunggu Anda." },
      off: { title: "Mati", text: "Tanpa status line dari claude-manager." },
    },
    done: { standard: "Status line standar ditampilkan.", minimal: "Status line minimal ditampilkan.", off: "Status line dimatikan." },
    undone: "Sudah dikembalikan.", title: "Status line", preview: "Preview", yours: "Status line Anda sendiri dipertahankan.", useOurs: "Pakai punya kami saja",
    notInstalled: "Status line belum bisa diubah sampai claude-manager terpasang di komputer ini. Untuk memasangnya, jalankan",
    inTerminal: "di terminal.",
    description: "Tampil di bawah prompt Claude Code. Menyala dari awal; pilih Mati untuk menyembunyikannya.",
    undo: "Batalkan", reload: "Muat ulang", what: "status line",
  },
);

type Notice = { tone: "success" | "danger"; text: string; undo?: StatusLineMode; etag?: string; reload?: boolean };

/** Notice after a save. Undo (set only for a first save) carries the etag that save returned, so a newer change is a 412. */
export function savedNotice(mode: StatusLineMode, etag: string, prev?: StatusLineMode): Notice {
  return prev ? { tone: "success", text: SAY().done[mode], undo: prev, etag } : { tone: "success", text: SAY().undone };
}

/** The card's content for one view; the preview is what the terminal renderer prints. */
export function StatusLineBody({ view, readOnly, busy, onPick }: { view: StatusLineView; readOnly: boolean; busy: boolean; onPick: (m: StatusLineMode) => void }) {
  const off = readOnly || busy || !view.installed;
  const t = SAY();
  return (
    <div className="flex flex-col gap-3">
      <fieldset className="grid gap-2 sm:grid-cols-3 max-sm:[&_label]:min-h-11 max-sm:[&_label]:items-center max-sm:[&_input]:size-6">
        <legend className="sr-only">{t.title}</legend>
        {MODES.map((m) => <Choice key={m} name="statusline" checked={view.mode === m} disabled={off} onChange={() => onPick(m)} title={t.choice[m].title} text={t.choice[m].text} />)}
      </fieldset>
      {view.mode !== "off" && (
        <pre aria-label={t.preview}className="rounded-md bg-foreground/[0.04] px-3 py-2 font-mono text-xs break-words whitespace-pre-wrap">{view.preview[view.mode].join("\n")}</pre>
      )}
      {view.state === "yours" && (
        <p className="flex flex-wrap items-center gap-x-2 text-sm">
          {t.yours}
          {!readOnly && view.installed && <Button size="sm" variant="outline" disabled={busy} onClick={() => onPick("standard")} className={TAP}>{t.useOurs}</Button>}
        </p>
      )}
      {!view.installed && <p className="text-sm text-muted-foreground">{t.notInstalled} <code className="rounded-sm bg-muted px-1 font-mono text-xs">claude-manager install</code> {t.inTerminal}</p>}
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
  const t = SAY();
  return (
    <Card>
      <CardHeader><CardTitle>{t.title}</CardTitle><CardDescription>{t.description}</CardDescription></CardHeader>
      <CardContent className="flex flex-col gap-3">
        {notice && (
          <NoticeBar tone={notice.tone} onClose={() => setNotice(null)}>
            <span className="flex flex-wrap items-center gap-2">
              {notice.text}
              {notice.undo && notice.etag && <Button size="xs" variant="outline" disabled={busy} className={TAP} onClick={() => void pick(notice.undo!, notice.etag!)}>{t.undo}</Button>}
              {notice.reload && <Button size="xs" variant="outline" className={TAP} onClick={() => { setNotice(null); reload(); }}>{t.reload}</Button>}
            </span>
          </NoticeBar>
        )}
        <Async state={state} what={t.what} reload={reload}>
          {(view) => <StatusLineBody view={view} readOnly={readOnly} busy={busy} onPick={(m) => void pick(m, view.etag, view.mode ?? "off")} />}
        </Async>
      </CardContent>
    </Card>
  );
}
