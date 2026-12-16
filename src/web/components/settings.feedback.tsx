import { useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { FeedbackInbox } from "@/components/feedback.inbox.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { SettingGroup } from "@/components/settings.generic.tsx";
import { saveTokenField } from "@/components/telegram.steps.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import {
  failureText, nextRetryText, putReaderToken, READER_CLI, REASON_FIX, REASON_TEXT, removeReaderToken, runFeedbackTest, sendQueuedNow, testText,
  useFeedback, type FeedbackView, type TestWhich,
} from "@/lib/feedback.client.ts";
import { plural } from "@/lib/format.ts";
import { ENTRIES, type SettingEntry } from "@/lib/settings.registry.ts";

// Settings › Feedback: the server address with a live Test, the one optional reader token, the inbox it unlocks, and the
// waiting queue with Send now. Reports are sent without any token. The token typed here is sent once with PUT and cleared
// from the field; the page only ever learns "set" or "not set".

type Note = { tone: "success" | "danger" | "warning" | "info"; text: string } | null;
const entry = (id: string): SettingEntry => ENTRIES.find((e) => e.id === id)!;
const Code = ({ children }: { children: string }) => <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs break-all">{children}</code>;
const BTN = "max-sm:min-h-11";
const OLD_SERVER_TEXT = "Waiting: the feedback server needs its update. Reports stay queued and send by themselves later.";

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
export function TestButton({ which, disabled, label = "Test" }: { which: TestWhich; disabled: boolean; label?: string }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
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
      <div><Button type="button" variant="outline" size="sm" className={BTN} disabled={disabled || busy} onClick={run}>{busy ? "Testing…" : label}</Button></div>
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
  async function submit(e: FormEvent) {
    e.preventDefault();
    const token = input.current?.value.trim() ?? "";
    if (!token) return;
    setBusy(true);
    setNote(null);
    try {
      await saveTokenField(input.current, token, putReaderToken);
      setFilled(false);
      setNote({ tone: "success", text: "Saved. The inbox below loads with it." });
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
      setNote({ tone: "info", text: "Removed from this computer." });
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
        <p className="text-xs" role="status">{set ? <span className="text-tone-success-fg">Saved on this computer (hidden).</span> : <span className="text-muted-foreground">Not set. Reports are still sent.</span>}</p>
        <label htmlFor={field} className="sr-only">Reader token</label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input ref={input} id={field} type="password" autoComplete="off" spellCheck={false} disabled={disabled || busy}
            placeholder={set ? "Paste a new token to replace it" : "Paste the token"} onChange={(e) => setFilled(e.target.value.trim() !== "")} />
          <div className="flex shrink-0 flex-wrap gap-2">
            <Button type="submit" size="sm" className={BTN} disabled={disabled || busy || !filled}>{busy ? "Saving…" : "Save"}</Button>
            {set && <Button type="button" size="sm" variant="outline" className={BTN} disabled={disabled || busy} onClick={() => setConfirm(true)}>Remove</Button>}
          </div>
        </div>
        {note && <NoticeBar tone={note.tone} onClose={() => setNote(null)}>{note.text}</NoticeBar>}
        <TestButton which="reader" disabled={disabled || !set} label="Test the reader token" />
        <p className="text-xs text-muted-foreground">Or, in a terminal on this computer: <Code>{READER_CLI}</Code></p>
      </form>
      <ConfirmDialog open={confirm} title="Remove the reader token?" confirmLabel="Remove" destructive onConfirm={remove} onCancel={() => setConfirm(false)}
        body="The inbox is hidden on this computer until a reader token is saved again. Sending reports is not affected." />
    </>
  );
}

/** Waiting reports: how many, why, the last error, the next retry, and Send now. */
export function QueueCard({ view, disabled, onChanged, now = Date.now() }: { view: FeedbackView; disabled: boolean; onChanged: () => void; now?: number }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note>(null);
  const q = view.queue;
  async function send() {
    setBusy(true);
    setNote(null);
    try {
      const r = await sendQueuedNow();
      setNote(r.sent > 0
        ? { tone: "success", text: `Sent ${plural(r.sent, "report")}.${r.queue.waiting ? ` ${plural(r.queue.waiting, "report")} still waiting.` : ""}` }
        : { tone: "warning", text: r.queue.reason ? `Nothing could be sent. ${REASON_TEXT[r.queue.reason]} ${REASON_FIX[r.queue.reason]}` : "Nothing was waiting." });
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
      <p role="status" className="font-medium">{q.waiting ? `${plural(q.waiting, "report")} waiting` : "Nothing waiting. Every report was delivered."}</p>
      {q.waiting > 0 && q.reason && (
        <div className="rounded-md border border-tone-warning-border bg-tone-warning-bg p-3 text-tone-warning-fg">
          {oldServer ? <p>{OLD_SERVER_TEXT}</p> : <><p>{REASON_TEXT[q.reason]}</p><p className="mt-1 text-xs">{REASON_FIX[q.reason]}</p></>}
        </div>
      )}
      {q.waiting > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {q.lastError && q.reason && <><dt>Last error</dt><dd className="break-words">{q.lastError}</dd></>}
          {retry && <><dt>Next try</dt><dd>{retry}</dd></>}
        </dl>
      )}
      {note && <NoticeBar tone={note.tone} onClose={() => setNote(null)}>{note.text}</NoticeBar>}
      {q.waiting > 0 && !oldServer && <div><Button type="button" size="sm" className={BTN} disabled={disabled || busy} onClick={send}>{busy ? "Sending…" : "Send now"}</Button></div>}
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
  return (
    <>
      {locked && <p className="text-xs text-fg-subtle">This dashboard is read-only; change feedback on the computer that runs claude-manager.</p>}
      <SettingGroup title="Server">
        {urlRow}
        <Block id="feedback-test"><TestButton which="url" disabled={locked} label="Test the server" /></Block>
      </SettingGroup>
      {!v && (view.error
        ? <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load the feedback settings. {failureText(view.error)}</p>
        : <p role="status" className="text-sm text-muted-foreground">Loading…</p>)}
      {v && (
        <>
          <SettingGroup title="Inbox">
            <Block id="feedback-reader"><TokenField set={v.reader.set} disabled={locked} onChanged={reload} /></Block>
            <Block id="feedback-inbox"><FeedbackInbox readerSet={v.reader.set} disabled={locked} /></Block>
          </SettingGroup>
          <SettingGroup title="Waiting reports">
            <Block id="feedback-queue"><QueueCard view={v} disabled={locked} onChanged={reload} /></Block>
          </SettingGroup>
        </>
      )}
    </>
  );
}
