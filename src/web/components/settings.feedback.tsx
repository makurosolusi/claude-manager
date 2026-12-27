import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Check, CircleSlash, Clock, Lock, TriangleAlert } from "lucide-react";
import { LineMark } from "@/components/settings.mark.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { AdvancedFold, SettingGroup } from "@/components/settings.generic.tsx";
import { saveTokenField } from "@/components/telegram.steps.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import {
  failureText, nextRetryText, putReaderToken, READER_CLI, REASON_FIX, REASON_TEXT, removeReaderToken, runFeedbackTest, sendQueuedNow, testText,
  type FeedbackView, type TestWhich,
} from "@/lib/feedback.client.ts";
import { useFeedback } from "@/lib/feedback.use.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { ENTRIES, type SettingEntry } from "@/lib/settings.registry.ts";
import { words } from "../../lang/lang.ts";

// Settings › Feedback: the server address with a live Test, the one optional reader token, the inbox it unlocks, and the
// waiting queue with Send now. Reports are sent without any token. The token typed here is sent once with PUT and cleared
// from the field; the page only ever learns "set" or "not set".

const SAY = words(
  {
    oldServer: "Waiting: the feedback server needs its update. Reports stay queued and send by themselves later.",
    test: "Test", testing: "Testing…",
    saved: "Saved. Inbox › Feedback shows the reports now.",
    removed: "Removed from this computer.",
    set: "Saved on this computer (hidden).", unset: "Not set. Reports are still sent.",
    tokenLabel: "Reader token", replace: "Paste a new token to replace it", paste: "Paste the token",
    saving: "Saving…", save: "Save", remove: "Remove",
    testToken: "Test the reader token",
    terminal: "Or, in a terminal on this computer:",
    removeTitle: "Remove the reader token?",
    removeBody: "Inbox › Feedback is hidden on this computer until a reader token is saved again. Sending reports is not affected.",
    sent: (sent: number, left: number) => `Sent ${plural(sent, "report")}.${left ? ` ${plural(left, "report")} still waiting.` : ""}`,
    nothingSent: (why: string) => `Nothing could be sent. ${why}`,
    nothingWaiting: "Nothing was waiting.",
    waiting: (n: number) => `${plural(n, "report")} waiting`,
    delivered: "Nothing waiting. Every report was delivered.",
    lastError: "Last error", nextTry: "Next try",
    sending: "Sending…", sendNow: "Send now",
    readOnly: "This dashboard is read-only; change feedback on the computer that runs claude-manager.",
    loadFailed: (why: string) => `Couldn't load the feedback settings. ${why}`,
    loading: "Loading…",
    testServer: "Test the server",
  },
  {
    oldServer: "Menunggu: server feedback perlu di-update. Laporan tetap antre dan nanti kirim sendiri.",
    test: "Tes", testing: "Mengetes…",
    saved: "Tersimpan. Inbox › Feedback sekarang menampilkan laporan.",
    removed: "Dihapus dari komputer ini.",
    set: "Tersimpan di komputer ini (disembunyikan).", unset: "Belum diisi. Laporan tetap dikirim.",
    tokenLabel: "Token pembaca", replace: "Tempel token baru untuk menggantinya", paste: "Tempel token",
    saving: "Menyimpan…", save: "Simpan", remove: "Hapus",
    testToken: "Tes token pembaca",
    terminal: "Atau, di terminal komputer ini:",
    removeTitle: "Hapus token pembaca?",
    removeBody: "Inbox › Feedback disembunyikan di komputer ini sampai token pembaca disimpan lagi. Pengiriman laporan tidak terpengaruh.",
    sent: (sent, left) => `${fmtInt(sent)} laporan terkirim.${left ? ` ${fmtInt(left)} laporan masih menunggu.` : ""}`,
    nothingSent: (why) => `Tidak ada yang bisa dikirim. ${why}`,
    nothingWaiting: "Tidak ada yang menunggu.",
    waiting: (n) => `${fmtInt(n)} laporan menunggu`,
    delivered: "Tidak ada yang menunggu. Semua laporan sudah terkirim.",
    lastError: "Error terakhir", nextTry: "Coba lagi",
    sending: "Mengirim…", sendNow: "Kirim sekarang",
    readOnly: "Dashboard ini hanya-baca; ubah feedback di komputer yang menjalankan claude-manager.",
    loadFailed: (why) => `Pengaturan feedback tidak bisa dimuat. ${why}`,
    loading: "Memuat…",
    testServer: "Tes server",
  },
);

type Note = { tone: "success" | "danger" | "warning" | "info"; text: string } | null;
const entry = (id: string): SettingEntry => ENTRIES.find((e) => e.id === id)!;
const Code = ({ children }: { children: string }) => <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs break-all">{children}</code>;
const BTN = "max-sm:min-h-11";

/** An entry's label and help with its body underneath, and the anchor `?focus=` scrolls to. */
function Block({ id, children }: { id: string; children: ReactNode }) {
  const e = entry(id);
  return (
    <div id={`setting-${e.id}`} className="flex scroll-mt-20 flex-col gap-3 px-4 py-3 transition-colors duration-700 data-[flash]:bg-tone-info-bg">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-medium text-foreground">{e.label}</span>
        <p className="text-xs text-muted-foreground">{e.help}</p>
      </div>
      {children}
    </div>
  );
}

/** A Test button and its plain-words result. */
export function TestButton({ which, disabled, label }: { which: TestWhich; disabled: boolean; label?: string }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const t = SAY();
  async function run() {
    setBusy(true);
    setNote(null);
    try {
      setNote(testText(which, await runFeedbackTest(which)));
    } catch (err) {
      setNote({ tone: "danger", text: failureText(err) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex flex-col gap-2">
      <div><Button type="button" variant="outline" size="sm" className={BTN} busy={busy && "web"} disabled={disabled || busy} onClick={run}>{busy ? t.testing : (label ?? t.test)}</Button></div>
      {note && <NoticeBar tone={note.tone} onClose={() => setNote(null)} autoDismissMs={0}>{note.text}</NoticeBar>}
    </div>
  );
}

/** A masked token field: saved with PUT, then emptied, so the token never stays in the page (nor in a `value` attribute). */
export function TokenField({ set, disabled, onChanged }: { set: boolean; disabled: boolean; onChanged: () => void }) {
  // Uncontrolled: React would mirror a controlled value into the `value` attribute, putting the token in the DOM.
  const input = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const [confirm, setConfirm] = useState(false);
  const field = useId();
  const t = SAY();
  async function submit(e: FormEvent) {
    e.preventDefault();
    const token = input.current?.value.trim() ?? "";
    if (!token) return;
    setBusy(true);
    setNote(null);
    try {
      await saveTokenField(input.current, token, putReaderToken);
      setFilled(false);
      setNote({ tone: "success", text: SAY().saved });
      onChanged();
    } catch (err) {
      setNote({ tone: "danger", text: failureText(err) });
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    setConfirm(false);
    setBusy(true);
    try {
      await removeReaderToken();
      setNote({ tone: "info", text: SAY().removed });
      onChanged();
    } catch (err) {
      setNote({ tone: "danger", text: failureText(err) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <form className="flex flex-col gap-2" onSubmit={submit}>
        <p className="text-xs" role="status">{set ? <span className="text-tone-success-fg"><LineMark icon={Check} small />{t.set}</span> : <span className="text-muted-foreground"><LineMark icon={CircleSlash} small />{t.unset}</span>}</p>
        <label htmlFor={field} className="sr-only">{t.tokenLabel}</label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input ref={input} id={field} type="password" autoComplete="off" spellCheck={false} disabled={disabled || busy}
            placeholder={set ? t.replace : t.paste} onChange={(e) => setFilled(e.target.value.trim() !== "")} />
          <div className="flex shrink-0 flex-wrap gap-2">
            <Button type="submit" size="sm" className={BTN} busy={busy && "write"} disabled={disabled || busy || !filled}>{busy ? t.saving : t.save}</Button>
            {set && <Button type="button" size="sm" variant="outline" className={BTN} disabled={disabled || busy} onClick={() => setConfirm(true)}>{t.remove}</Button>}
          </div>
        </div>
        {note && <NoticeBar tone={note.tone} onClose={() => setNote(null)}>{note.text}</NoticeBar>}
        <TestButton which="reader" disabled={disabled || !set} label={t.testToken} />
        <p className="text-xs text-muted-foreground">{t.terminal} <Code>{READER_CLI}</Code></p>
      </form>
      <ConfirmDialog open={confirm} title={t.removeTitle} confirmLabel={t.remove} destructive onConfirm={remove} onCancel={() => setConfirm(false)}
        body={t.removeBody} />
    </>
  );
}

/** Waiting reports: how many, why, the last error, the next retry, and Send now. */
export function QueueCard({ view, disabled, onChanged, now = Date.now() }: { view: FeedbackView; disabled: boolean; onChanged: () => void; now?: number }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const q = view.queue;
  const t = SAY();
  async function send() {
    setBusy(true);
    setNote(null);
    try {
      const r = await sendQueuedNow();
      setNote(r.sent > 0
        ? { tone: "success", text: SAY().sent(r.sent, r.queue.waiting) }
        : { tone: "warning", text: r.queue.reason ? SAY().nothingSent(`${REASON_TEXT()[r.queue.reason]} ${REASON_FIX()[r.queue.reason]}`) : SAY().nothingWaiting });
      onChanged();
    } catch (err) {
      setNote({ tone: "danger", text: failureText(err) });
    } finally {
      setBusy(false);
    }
  }
  const retry = nextRetryText(q.nextAt, now);
  const oldServer = q.reason === "unauthorized"; // no token accepted: only a server update helps, so no Send now
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p role="status" className="font-medium"><LineMark icon={q.waiting ? Clock : Check} />{q.waiting ? t.waiting(q.waiting) : t.delivered}</p>
      {q.waiting > 0 && q.reason && (
        <div className="rounded-md bg-tone-warning-bg p-3 text-tone-warning-fg">
          {oldServer ? <p>{t.oldServer}</p> : <><p>{REASON_TEXT()[q.reason]}</p><p className="mt-1 text-xs">{REASON_FIX()[q.reason]}</p></>}
        </div>
      )}
      {q.waiting > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {q.lastError && q.reason && <><dt>{t.lastError}</dt><dd className="break-words">{q.lastError}</dd></>}
          {retry && <><dt>{t.nextTry}</dt><dd>{retry}</dd></>}
        </dl>
      )}
      {note && <NoticeBar tone={note.tone} onClose={() => setNote(null)}>{note.text}</NoticeBar>}
      {q.waiting > 0 && !oldServer && <div><Button type="button" size="sm" className={BTN} busy={busy && "send"} disabled={disabled || busy} onClick={send}>{busy ? t.sending : t.sendNow}</Button></div>}
    </div>
  );
}

/** The whole Feedback section. `urlRow` is the generic row of the `feedbackUrl` config key; `write`: a writable dashboard. */
export function FeedbackSettings({ write, urlRow }: { write: boolean; urlRow: ReactNode }) {
  const [tick, setTick] = useState(0);
  const view = useFeedback(tick);
  const reload = () => setTick((t) => t + 1);
  const v = view.data;
  const locked = !write;
  const t = SAY();
  return (
    <>
      {locked && <p className="text-xs text-fg-subtle"><LineMark icon={Lock} small />{t.readOnly}</p>}
      {!v && (view.error
        ? <p role="alert" className="text-sm text-tone-danger-fg"><LineMark icon={TriangleAlert} />{t.loadFailed(failureText(view.error))}</p>
        : <p role="status" className="text-sm text-muted-foreground">{t.loading}</p>)}
      {v && (
        <>
          <SettingGroup>
            <Block id="feedback-queue"><QueueCard view={v} disabled={locked} onChanged={reload} /></Block>
          </SettingGroup>
        </>
      )}
      <AdvancedFold>
        {v && <Block id="feedback-reader"><TokenField set={v.reader.set} disabled={locked} onChanged={reload} /></Block>}
        {urlRow}
        <Block id="feedback-test"><TestButton which="url" disabled={locked} label={t.testServer} /></Block>
      </AdvancedFold>
    </>
  );
}
