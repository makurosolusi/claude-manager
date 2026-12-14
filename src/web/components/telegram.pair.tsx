import { useState } from "react";
import { Check, X } from "lucide-react";
import type { TelegramStatus } from "../../telegram/telegram.verbs.types.ts";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { TelegramQr } from "@/components/telegram.qr.tsx";
import { Button } from "@/components/ui/button.tsx";
import { checklist, confirmPair, recoveryText, sendTest, startPair, who } from "@/lib/telegram.client.ts";

// Steps 4-5 of Settings › Telegram: the one-time link, the owner's confirmation here (H3), then a test message and the checklist.

/** Runs one write with a busy flag and the recovery text on failure; `done` gets the result. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run<T>(fn: () => Promise<T>, done: (r: T) => void) {
    setBusy(true);
    setError(null);
    try {
      done(await fn());
    } catch (err) {
      setError(recoveryText(err));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, clear: () => setError(null), run };
}

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** Step 4: a one-time deep link and QR; when the bot sees /start, the owner confirms who it was. */
export function PairStep({ status, disabled, onChange }: { status: TelegramStatus; disabled: boolean; onChange: (s: TelegramStatus) => void }) {
  const a = useAction();
  const pair = status.pair;
  const fresh = () => a.run(startPair, onChange);
  if (status.owner) return <p role="status" className="text-sm text-tone-success-fg">Paired as {who(status.owner)}.</p>;
  return (
    <div className="flex flex-col gap-3">
      {a.error && <NoticeBar tone="danger" onClose={a.clear}>{a.error}</NoticeBar>}
      {!pair && (
        <>
          <p className="text-sm text-foreground">Make a one-time link, open it on your phone and tap Start. Only you should open it.</p>
          <div><Button type="button" disabled={disabled || a.busy} onClick={fresh}>Make the link</Button></div>
        </>
      )}
      {pair && !pair.candidate && (
        <>
          <TelegramQr link={pair.link} label={`QR code that opens @${status.bot?.username ?? "your bot"} with a one-time code`} />
          <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
            Tap Start in Telegram; this page updates when the bot sees you. The link works once, until {time(pair.expiresAt)}.
          </p>
          <div><Button type="button" variant="outline" disabled={disabled || a.busy} onClick={fresh}>New link</Button></div>
        </>
      )}
      {pair?.candidate && (
        <div role="group" aria-live="assertive" aria-labelledby="tg-confirm-title" className="flex flex-col gap-3 rounded-md border bg-muted/40 p-3">
          <p id="tg-confirm-title" className="text-sm font-medium text-foreground">Pair with {who(pair.candidate)}?</p>
          <p className="text-xs text-muted-foreground">Confirm only if this is your own Telegram account. That account will get your notifications and can talk to your manager.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={disabled || a.busy} onClick={() => a.run(() => confirmPair(pair.candidate!.userId), onChange)}>Confirm</Button>
            <Button type="button" variant="outline" disabled={disabled || a.busy} onClick={fresh}>Not me, new link</Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** The four checks of the last step, each with what to do when it is not done yet. */
export function Checklist({ status, now }: { status: TelegramStatus; now: number }) {
  return (
    <ul aria-label="Telegram setup checklist" className="flex flex-col gap-1.5">
      {checklist(status, now).map((c) => (
        <li key={c.id} className="flex items-start gap-2 text-sm">
          {c.ok ? <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-tone-success-fg" /> : <X aria-hidden className="mt-0.5 size-4 shrink-0 text-tone-danger-fg" />}
          <span className="flex flex-col">
            <span className="text-foreground">{c.label}<span className="sr-only">: {c.ok ? "done" : "not yet"}</span></span>
            {!c.ok && <span className="text-xs text-muted-foreground">{c.hint}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Step 5: Send test and the checklist. */
export function TestStep({ status, disabled, now, onSent }: { status: TelegramStatus; disabled: boolean; now: number; onSent: () => void }) {
  const a = useAction();
  const [sent, setSent] = useState(false);
  return (
    <div className="flex flex-col gap-3">
      {status.owner && <p className="text-sm text-foreground">Paired as {who(status.owner)}.</p>}
      {a.error && <NoticeBar tone="danger" onClose={a.clear}>{a.error}</NoticeBar>}
      {sent && <NoticeBar tone="success" onClose={() => setSent(false)}>Test message sent. Check Telegram.</NoticeBar>}
      <div><Button type="button" disabled={disabled || a.busy || !status.owner} onClick={() => a.run(sendTest, () => { setSent(true); onSent(); })}>{a.busy ? "Sending…" : "Send test"}</Button></div>
      <Checklist status={status} now={now} />
    </div>
  );
}
