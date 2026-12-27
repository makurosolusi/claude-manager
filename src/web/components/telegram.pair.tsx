import { useState } from "react";
import { Check, X } from "lucide-react";
import { LineMark } from "@/components/settings.mark.tsx";
import type { TelegramStatus } from "../../telegram/telegram.verbs.types.ts";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { TelegramQr } from "@/components/telegram.qr.tsx";
import { Button } from "@/components/ui/button.tsx";
import { checklist, confirmPair, recoveryText, sendTest, startPair, who } from "@/lib/telegram.client.ts";
import { fmtClock } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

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

const SAY = words(
  {
    pairedAs: (who: string) => `Paired as ${who}.`, intro: "Make a one-time link, open it on your phone and tap Start. Only you should open it.", make: "Make the link",
    qr: (bot: string) => `QR code that opens @${bot} with a one-time code`, yourBot: "your bot",
    tap: (until: string) => `Tap Start in Telegram; this page updates when the bot sees you. The link works once, until ${until}.`, newLink: "New link",
    pairWith: (who: string) => `Pair with ${who}?`, only: "Confirm only if this is your own Telegram account. That account will get your notifications and can talk to your manager.",
    confirm: "Confirm", notMe: "Not me, new link", checklist: "Telegram setup checklist", done: "done", notYet: "not yet",
    sent: "Test message sent. Check Telegram.", sending: "Sending…", sendTest: "Send test",
  },
  {
    pairedAs: (who: string) => `Pasangan Anda: ${who}.`, intro: "Buat link sekali pakai, buka di ponsel Anda lalu ketuk Start. Hanya Anda yang boleh membukanya.", make: "Buat link",
    qr: (bot: string) => `Kode QR untuk membuka @${bot} dengan kode sekali pakai`, yourBot: "bot Anda",
    tap: (until: string) => `Ketuk Start di Telegram; halaman ini berubah saat bot melihat Anda. Link hanya berlaku sekali, sampai ${until}.`, newLink: "Link baru",
    pairWith: (who: string) => `Pasangkan dengan ${who}?`, only: "Konfirmasi hanya jika ini akun Telegram Anda sendiri. Akun itu akan menerima notifikasi Anda dan bisa bicara dengan manager Anda.",
    confirm: "Konfirmasi", notMe: "Bukan saya, link baru", checklist: "Checklist penyiapan Telegram", done: "selesai", notYet: "belum",
    sent: "Pesan tes terkirim. Periksa Telegram.", sending: "Mengirim…", sendTest: "Kirim tes",
  },
);

const time = (iso: string) => fmtClock(new Date(iso));

/** Step 4: a one-time deep link and QR; when the bot sees /start, the owner confirms who it was. */
export function PairStep({ status, disabled, onChange }: { status: TelegramStatus; disabled: boolean; onChange: (s: TelegramStatus) => void }) {
  const a = useAction();
  const pair = status.pair;
  const fresh = () => a.run(startPair, onChange);
  const t = SAY();
  if (status.owner) return <p role="status" className="text-sm text-tone-success-fg"><LineMark icon={Check} />{t.pairedAs(who(status.owner))}</p>;
  return (
    <div className="flex flex-col gap-3">
      {a.error && <NoticeBar tone="danger" onClose={a.clear}>{a.error}</NoticeBar>}
      {!pair && (
        <>
          <p className="text-sm text-foreground">{t.intro}</p>
          <div><Button type="button" disabled={disabled || a.busy} onClick={fresh}>{t.make}</Button></div>
        </>
      )}
      {pair && !pair.candidate && (
        <>
          <TelegramQr link={pair.link} label={t.qr(status.bot?.username ?? t.yourBot)} />
          <p role="status" aria-live="polite" className="text-sm text-muted-foreground">{t.tap(time(pair.expiresAt))}</p>
          <div><Button type="button" variant="outline" disabled={disabled || a.busy} onClick={fresh}>{t.newLink}</Button></div>
        </>
      )}
      {pair?.candidate && (
        <div role="group" aria-live="assertive" aria-labelledby="tg-confirm-title" className="flex flex-col gap-3 rounded-md bg-foreground/[0.04] p-3">
          <p id="tg-confirm-title" className="text-sm font-medium text-foreground">{t.pairWith(who(pair.candidate))}</p>
          <p className="text-xs text-muted-foreground">{t.only}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={disabled || a.busy} onClick={() => a.run(() => confirmPair(pair.candidate!.userId), onChange)}>{t.confirm}</Button>
            <Button type="button" variant="outline" disabled={disabled || a.busy} onClick={fresh}>{t.notMe}</Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** The four checks of the last step, each with what to do when it is not done yet. */
export function Checklist({ status, now }: { status: TelegramStatus; now: number }) {
  const t = SAY();
  return (
    <ul aria-label={t.checklist} className="flex flex-col gap-1.5">
      {checklist(status, now).map((c) => (
        <li key={c.id} className="flex items-start gap-2 text-sm">
          {c.ok ? <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-tone-success-fg" /> : <X aria-hidden className="mt-0.5 size-4 shrink-0 text-tone-danger-fg" />}
          <span className="flex flex-col">
            <span className="text-foreground">{c.label}<span className="sr-only">: {c.ok ? t.done : t.notYet}</span></span>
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
  const t = SAY();
  return (
    <div className="flex flex-col gap-3">
      {status.owner && <p className="text-sm text-foreground">{t.pairedAs(who(status.owner))}</p>}
      {a.error && <NoticeBar tone="danger" onClose={a.clear}>{a.error}</NoticeBar>}
      {sent && <NoticeBar tone="success" onClose={() => setSent(false)}>{t.sent}</NoticeBar>}
      <div><Button type="button" busy={a.busy && "send"} disabled={disabled || a.busy || !status.owner} onClick={() => a.run(sendTest, () => { setSent(true); onSent(); })}>{a.busy ? t.sending : t.sendTest}</Button></div>
      <Checklist status={status} now={now} />
    </div>
  );
}
