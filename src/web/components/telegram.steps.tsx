import { useId, useRef, useState, type FormEvent } from "react";
import { Check, TriangleAlert } from "lucide-react";
import { LineMark } from "@/components/settings.mark.tsx";
import { cleanTokenPaste } from "../../server/telegram.leak.ts";
import type { BotInfo } from "../../telegram/telegram.types.ts";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { TelegramQr } from "@/components/telegram.qr.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { BOTFATHER_URL, putToken, recoveryText, tokenShape, TOKEN_CLI } from "@/lib/telegram.client.ts";
import { words } from "../../lang/lang.ts";

// Steps 1-3 of Settings › Telegram: create a bot with BotFather, paste its token, and see the bot Telegram confirmed (getMe).

const Code = ({ children }: { children: string }) => <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">{children}</code>;

const SAY = words(
  {
    qr: "QR code that opens BotFather in Telegram", openFather: "Open BotFather", sendNewbot: "In BotFather send",
    name: "Choose a name, such as \"My claude-manager\".", username: "Choose a username that ends in", such: ", such as", reply: "BotFather replies with a token. Copy it.",
    have: "I have the token", looksLike: "It looks like", hidden: ". It stays hidden and is never shown again.",
    badShape: "This is not a bot token yet: digits, a colon, then 35 letters, digits, _ or -.", good: "Looks like a bot token", trimmed: " (spaces and quotes removed)",
    token: "Bot token", checking: "Checking with Telegram…", save: "Check and save", back: "Back", terminal: "Or, in a terminal on this computer:",
    leaked: "This token appears in a chat stored on this computer, so treat it as leaked. In BotFather send",
    leakedRest: ", pick your bot, and paste the new token here with Replace token.", confirmed: "Telegram confirmed the bot", next: "Continue",
  },
  {
    qr: "Kode QR untuk membuka BotFather di Telegram", openFather: "Buka BotFather", sendNewbot: "Di BotFather kirim",
    name: "Pilih nama, misalnya \"My claude-manager\".", username: "Pilih username yang berakhiran", such: ", misalnya", reply: "BotFather membalas dengan token. Salin.",
    have: "Saya sudah punya token", looksLike: "Bentuknya seperti", hidden: ". Token tetap tersembunyi dan tidak pernah ditampilkan lagi.",
    badShape: "Ini belum token bot: angka, titik dua, lalu 35 huruf, angka, _ atau -.", good: "Sudah seperti token bot", trimmed: " (spasi dan tanda kutip dibuang)",
    token: "Token bot", checking: "Memeriksa ke Telegram…", save: "Periksa dan simpan", back: "Kembali", terminal: "Atau, di terminal pada komputer ini:",
    leaked: "Token ini ada di chat yang tersimpan di komputer ini, jadi anggap sudah bocor. Di BotFather kirim",
    leakedRest: ", pilih bot Anda, lalu tempel token baru di sini lewat Ganti token.", confirmed: "Telegram mengonfirmasi bot", next: "Lanjut",
  },
);

/** Step 1: BotFather link and QR, and the /newbot steps. */
export function BotFatherStep({ onNext }: { onNext: () => void }) {
  const t = SAY();
  return (
    <div className="flex flex-col gap-3">
      <TelegramQr link={BOTFATHER_URL} label={t.qr} open={t.openFather} />
      <ol className="list-decimal space-y-1 pl-5 text-sm text-foreground">
        <li>{t.sendNewbot} <Code>/newbot</Code>.</li>
        <li>{t.name}</li>
        <li>{t.username} <Code>bot</Code>{t.such} <Code>my_claude_manager_bot</Code>.</li>
        <li>{t.reply}</li>
      </ol>
      <div><Button type="button" onClick={onNext}>{t.have}</Button></div>
    </div>
  );
}

/** What a paste looks like, said as it is typed. */
function ShapeHint({ id, raw }: { id: string; raw: string }) {
  const shape = tokenShape(raw, cleanTokenPaste);
  const t = SAY();
  if (shape.kind === "empty") return <p id={id} className="text-xs text-muted-foreground">{t.looksLike} <Code>123456789:AA…</Code>{t.hidden}</p>;
  if (shape.kind === "bad") return <p id={id} role="status" className="text-xs text-tone-danger-fg"><LineMark icon={TriangleAlert} small />{t.badShape}</p>;
  return <p id={id} role="status" className="text-xs text-tone-success-fg"><LineMark icon={Check} small />{t.good}{shape.trimmed ? t.trimmed : ""}.</p>;
}

/** Saves `token` with `put`, then empties `field`, so the secret never stays in the page; on a failure the field keeps it for a retry. */
export async function saveTokenField<R>(field: { value: string } | null, token: string, put: (token: string) => Promise<R>): Promise<R> {
  const r = await put(token);
  if (field) field.value = "";
  return r;
}

/** Step 2: the masked token field; on success Telegram's answer moves the wizard on. */
export function TokenStep({ disabled, onSaved, onBack }: { disabled: boolean; onSaved: (bot: BotInfo, leaked: boolean) => void; onBack?: () => void }) {
  // Uncontrolled: React would mirror a controlled value into the `value` attribute, putting the token in the DOM.
  const input = useRef<HTMLInputElement>(null);
  const [raw, setRaw] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useId();
  const shape = tokenShape(raw, cleanTokenPaste);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (shape.kind !== "ok") return;
    setBusy(true);
    setError(null);
    try {
      const r = await saveTokenField(input.current, shape.token, putToken);
      setRaw("");
      onSaved(r.bot, r.leaked);
    } catch (err) {
      setError(recoveryText(err));
    } finally {
      setBusy(false);
    }
  }
  const t = SAY();
  return (
    <form className="flex flex-col gap-2" onSubmit={submit}>
      <label htmlFor={field} className="text-sm font-medium text-foreground">{t.token}</label>
      <Input ref={input} id={field} type="password" autoComplete="off" spellCheck={false} disabled={disabled || busy}
        aria-describedby={`${field}-hint`} aria-invalid={shape.kind === "bad" || undefined} onChange={(e) => setRaw(e.target.value)} />
      <ShapeHint id={`${field}-hint`} raw={raw} />
      {error && <NoticeBar tone="danger" onClose={() => setError(null)}>{error}</NoticeBar>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={busy && "look"} disabled={disabled || busy || shape.kind !== "ok"}>{busy ? t.checking : t.save}</Button>
        {onBack && <Button type="button" variant="outline" onClick={onBack}>{t.back}</Button>}
      </div>
      <p className="text-xs text-muted-foreground">{t.terminal} <Code>{TOKEN_CLI}</Code></p>
    </form>
  );
}

/** The leak warning: the token sits in a stored chat, so anyone who reads it controls the bot. */
export function LeakWarning() {
  const t = SAY();
  return (
    <div role="alert" className="rounded-md bg-tone-warning-bg p-3 text-sm text-tone-warning-fg">
      <LineMark icon={TriangleAlert} />{t.leaked} <Code>/revoke</Code>{t.leakedRest}
    </div>
  );
}

/** Step 3: the bot Telegram confirmed with getMe. */
export function BotStep({ bot, leaked, onNext }: { bot: BotInfo; leaked: boolean; onNext: () => void }) {
  const t = SAY();
  return (
    <div className="flex flex-col gap-3">
      <p role="status" className="text-sm text-foreground"><LineMark icon={Check} />{t.confirmed} <strong>{bot.name}</strong> <span className="font-mono">@{bot.username}</span>.</p>
      {leaked && <LeakWarning />}
      <div><Button type="button" onClick={onNext}>{t.next}</Button></div>
    </div>
  );
}
