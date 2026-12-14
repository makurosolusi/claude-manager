import { useId, useRef, useState, type FormEvent } from "react";
import { cleanTokenPaste } from "../../server/telegram.leak.ts";
import type { BotInfo } from "../../telegram/telegram.types.ts";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { TelegramQr } from "@/components/telegram.qr.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { BOTFATHER_URL, putToken, recoveryText, tokenShape, TOKEN_CLI } from "@/lib/telegram.client.ts";

// Steps 1-3 of Settings › Telegram: create a bot with BotFather, paste its token, and see the bot Telegram confirmed (getMe).

const Code = ({ children }: { children: string }) => <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">{children}</code>;

/** Step 1: BotFather link and QR, and the /newbot steps. */
export function BotFatherStep({ onNext }: { onNext: () => void }) {
  return (
    <div className="flex flex-col gap-3">
      <TelegramQr link={BOTFATHER_URL} label="QR code that opens BotFather in Telegram" open="Open BotFather" />
      <ol className="list-decimal space-y-1 pl-5 text-sm text-foreground">
        <li>In BotFather send <Code>/newbot</Code>.</li>
        <li>Choose a name, such as "My claude-manager".</li>
        <li>Choose a username that ends in <Code>bot</Code>, such as <Code>my_claude_manager_bot</Code>.</li>
        <li>BotFather replies with a token. Copy it.</li>
      </ol>
      <div><Button type="button" onClick={onNext}>I have the token</Button></div>
    </div>
  );
}

/** What a paste looks like, said as it is typed. */
function ShapeHint({ id, raw }: { id: string; raw: string }) {
  const shape = tokenShape(raw, cleanTokenPaste);
  if (shape.kind === "empty") return <p id={id} className="text-xs text-muted-foreground">It looks like <Code>123456789:AA…</Code>. It stays hidden and is never shown again.</p>;
  if (shape.kind === "bad") return <p id={id} role="status" className="text-xs text-tone-danger-fg">This is not a bot token yet: digits, a colon, then 35 letters, digits, _ or -.</p>;
  return <p id={id} role="status" className="text-xs text-tone-success-fg">Looks like a bot token{shape.trimmed ? " (spaces and quotes removed)" : ""}.</p>;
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
  return (
    <form className="flex flex-col gap-2" onSubmit={submit}>
      <label htmlFor={field} className="text-sm font-medium text-foreground">Bot token</label>
      <Input ref={input} id={field} type="password" autoComplete="off" spellCheck={false} disabled={disabled || busy}
        aria-describedby={`${field}-hint`} aria-invalid={shape.kind === "bad" || undefined} onChange={(e) => setRaw(e.target.value)} />
      <ShapeHint id={`${field}-hint`} raw={raw} />
      {error && <NoticeBar tone="danger" onClose={() => setError(null)}>{error}</NoticeBar>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={disabled || busy || shape.kind !== "ok"}>{busy ? "Checking with Telegram…" : "Check and save"}</Button>
        {onBack && <Button type="button" variant="outline" onClick={onBack}>Back</Button>}
      </div>
      <p className="text-xs text-muted-foreground">Or, in a terminal on this computer: <Code>{TOKEN_CLI}</Code></p>
    </form>
  );
}

/** The leak warning: the token sits in a stored chat, so anyone who reads it controls the bot. */
export function LeakWarning() {
  return (
    <div role="alert" className="rounded-md border border-tone-warning-border bg-tone-warning-bg p-3 text-sm text-tone-warning-fg">
      This token appears in a chat stored on this computer, so treat it as leaked. In BotFather send <Code>/revoke</Code>, pick your bot,
      and paste the new token here with Replace token.
    </div>
  );
}

/** Step 3: the bot Telegram confirmed with getMe. */
export function BotStep({ bot, leaked, onNext }: { bot: BotInfo; leaked: boolean; onNext: () => void }) {
  return (
    <div className="flex flex-col gap-3">
      <p role="status" className="text-sm text-foreground">Telegram confirmed the bot <strong>{bot.name}</strong> <span className="font-mono">@{bot.username}</span>.</p>
      {leaked && <LeakWarning />}
      <div><Button type="button" onClick={onNext}>Continue</Button></div>
    </div>
  );
}
