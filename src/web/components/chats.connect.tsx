// Connecting his own Telegram account to the Messages card (docs/plans/messages-card-t2609.md, step 3).
// The pasted page and the password live only in their fields, never in React state.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type FormEvent, type ReactNode, type Ref } from "react";
import { Check, Copy, ExternalLink } from "lucide-react";
import { TAP, TAP_ROW } from "@/components/card.actions.tsx";
import { qrPath } from "@/components/telegram.qr.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { SkeletonBar } from "@/components/ui/skeleton.tsx";
import { clientPlatform, isMacPlatform } from "@/lib/browser.keys.ts";
import { codeOf } from "@/lib/chats.client.ts";
import { SAY } from "@/lib/chats.connect.say.ts";
import { readRegistration } from "@/lib/chats.paste.ts";
import { cn } from "@/lib/cn.ts";
import { copyText } from "@/lib/copy.text.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { clockAt } from "@/lib/workspace.dock.read.ts";
import { whyFailed } from "@/lib/workspace.files.ts";
import type { ChatsState, LinkBody } from "../../chats/chats.types.ts";

export interface ChatsConnectProps {
  /** Every state but "connecting" and "ready"; a trouble only when nothing is linked, or when Telegram refused the numbers. */
  state: Exclude<ChatsState, { step: "connecting" | "ready" }>;
  /** Asks for the QR code; with `id` and `hash` the registration is stored first. Rejects with a FilesError. */
  onLink: (body: LinkBody) => Promise<void>;
  onPassword: (password: string) => Promise<void>;
  /** Ends a sign-in that has begun. */
  onCancel: () => Promise<void>;
}

const APPS_URL = "https://my.telegram.org/apps";
const APP_TITLE = "claude-manager";
const PLATFORM = "Desktop";
const NAME_LETTERS = "abcdefghijklmnopqrstuvwxyz0123456789";
const QUIET = "text-xs text-muted-foreground";
const HEADING = "focus-ring rounded-sm text-sm font-medium";
const BAD = "text-xs text-tone-danger-fg";
/** The QR code and its skeleton: 192 px of code inside a white rim, in both themes. */
const CODE_BOX = "size-52 shrink-0 self-center rounded-md";

const why = (e: unknown): string => (codeOf(e) === "agent" ? SAY().agent : whyFailed(e));

const shortName = (): string => `cm${Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) => NAME_LETTERS[n % NAME_LETTERS.length]).join("")}`;

export function ChatsConnect({ state, onLink, onPassword, onCancel }: ChatsConnectProps) {
  const t = SAY();
  /** He opened or closed the steps himself; undefined: not touched. */
  const [open, setOpen] = useState<boolean>();
  const [needHash, setNeedHash] = useState(false);
  const [pending, setPending] = useState(false);
  /** Why something failed, shown only in the view it happened in. */
  const [note, setNote] = useState<{ view: string; text: string } | null>(null);
  const sending = useRef(false);
  const appId = useRef<number | null>(null);
  const typed = useRef(0);
  const first = useRef<HTMLElement | null>(null);
  const secret = useRef<HTMLInputElement>(null);
  const takeFirst = (el: HTMLElement | null) => { first.current = el; };

  const refused = state.step === "trouble" && state.why === "app";
  // With the numbers stored there is nothing to fetch: a sign-in that ran out goes back to the row, not to step 1.
  const steps = (state.step === "unlinked" && !state.app && open === true) || (refused && open !== false);
  const view = steps ? "one" : state.step === "unlinked" || refused ? "row" : state.step === "start" || state.step === "scan" ? "two"
    : state.step === "trouble" ? `trouble-${state.why}` : "password";
  const failure = note?.view === view ? note.text : null;
  const wrong = state.step === "password" && state.wrong;
  const busy = pending || (state.step === "password" && state.busy);
  const trouble = state.step !== "trouble" ? "" : state.why === "offline" ? t.offline : state.why === "vault" ? t.vault : state.why === "app" ? t.refused
    : state.why === "failed" ? t.failed : state.until === null ? t.waitSome : t.wait(clockAt(state.until));
  const spoken = failure ?? (view === "one" ? [refused ? trouble : "", needHash ? t.hashOnly : `${t.register}. ${t.once}`].filter(Boolean).join(" ")
    : view === "two" ? `${t.last}. ${t.scanTitle}` : view === "password" ? (wrong ? t.wrong : t.password) : view === "row" ? "" : trouble);

  // The focus follows a new view, not the card's own appearing.
  const seen = useRef(view);
  useLayoutEffect(() => {
    if (seen.current === view) return;
    seen.current = view;
    first.current?.focus();
  }, [view]);
  useEffect(() => {
    if (!wrong || busy || !secret.current) return;
    secret.current.value = "";
    secret.current.focus();
  }, [wrong, busy]);

  const run = async (what: string, call: () => Promise<void>) => {
    if (sending.current) return;
    sending.current = true;
    setPending(true);
    setNote(null);
    try {
      await call();
    } catch (e) {
      setNote({ view, text: COULDNT()(what, why(e)) });
    } finally {
      sending.current = false;
      setPending(false);
    }
  };
  const forget = () => {
    appId.current = null;
    typed.current = 0;
    setNeedHash(false);
    setNote(null);
  };
  const close = () => { forget(); setOpen(false); };
  const cancel = () => {
    close();
    void onCancel().catch((e: unknown) => setNote({ view, text: COULDNT()(t.stop, why(e)) }));
  };

  /** `whole`: it came in one piece, so what is missing can be said; while he types, only a complete pair counts. */
  const take = (text: string, field: HTMLTextAreaElement, whole: boolean) => {
    const found = readRegistration(text);
    const id = found.id ?? appId.current;
    const complete = id !== null && found.hash !== null;
    if (!complete && !whole) return;
    field.value = "";
    typed.current = 0;
    if (sending.current) return;
    if (complete) {
      forget();
      void run(t.link, () => onLink({ id, hash: found.hash! }));
    } else if (found.id !== null) {
      appId.current = found.id;
      setNeedHash(true);
      setNote(null);
    } else setNote({ view, text: needHash ? t.hashOnly : t.what });
  };
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    e.preventDefault(); // the page never stands in the field
    take(e.clipboardData.getData("text"), e.currentTarget, true);
  };

  const sendPassword = (e: FormEvent) => {
    e.preventDefault();
    const field = secret.current;
    if (!field?.value || busy) return;
    const password = field.value;
    field.value = "";
    void run(t.send, () => onPassword(password));
  };

  /** `edge`: it stands first in its line, so its word lines up with the text above. */
  const cancelButton = (onClick: () => void, edge = true) => (
    <Button type="button" variant="ghost" size="xs" className={cn(TAP, "self-start", edge && "-ml-2")} onClick={onClick}>{t.cancel}</Button>
  );
  const problem = failure && <p className={BAD}>{failure}</p>;

  let body: ReactNode;
  if (view === "row") {
    const ended = state.step === "unlinked" && state.ended;
    const direct = state.step === "unlinked" && state.app;
    body = (
      <>
        <div className={cn("flex flex-wrap items-center justify-between gap-2", TAP_ROW)}>
          <p className={cn(QUIET, "min-w-0 flex-1 basis-40")}>{ended ? t.ended : t.offer}</p>
          <Button ref={takeFirst} type="button" variant="outline" size="xs" className={TAP} busy={pending && "run"}
            onClick={() => { if (direct) void run(t.link, () => onLink({})); else { setNote(null); setOpen(true); } }}>
            {ended ? t.again : t.connect}
          </Button>
        </div>
        {problem}
      </>
    );
  } else if (view === "one") {
    body = (
      <>
        <h3 className="text-sm font-medium">{t.register}</h3>
        <p className={QUIET}>{t.once}</p>
        {refused && <p className={BAD}>{trouble}</p>}
        <ol className="flex list-decimal flex-col gap-3 pl-4 text-xs marker:font-medium">
          <Form linkRef={takeFirst} />
          <li>
            <label className="flex flex-col gap-1.5">
              <span>{needHash ? t.hashOnly : t.paste(isMacPlatform(clientPlatform()) ? "⌘" : "Ctrl+")}</span>
              <textarea rows={2} readOnly={pending} aria-busy={pending} autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false}
                placeholder={needHash ? undefined : t.here}
                className="focus-ring w-full min-w-0 resize-none rounded-md border border-input bg-transparent px-3 py-2 text-base placeholder:text-muted-foreground md:text-sm dark:bg-input/30"
                onPaste={onPaste}
                onChange={(e) => {
                  const field = e.currentTarget;
                  const whole = field.value.length - typed.current > 1;
                  typed.current = field.value.length;
                  take(field.value, field, whole);
                }} />
            </label>
          </li>
        </ol>
        {pending && <SkeletonBar className="h-2 w-full" />}
        {problem}
        <p className={QUIET}>{t.next}</p>
        <details className={QUIET}>
          <summary className="focus-ring cursor-pointer rounded-sm py-1 max-sm:py-3 pointer-coarse:py-3">{t.errorOnly}</summary>
          <ul className="list-disc pl-5">{t.errorSteps.map((line) => <li key={line}>{line}</li>)}</ul>
        </details>
        <p className={QUIET}>{t.note}</p>
        {cancelButton(close)}
      </>
    );
  } else if (view === "two") {
    body = (
      <>
        <p className={QUIET}>{t.last}</p>
        <h3 ref={takeFirst} tabIndex={-1} className={HEADING}>{t.scanTitle}</h3>
        {state.step === "scan" ? <Code url={state.url} label={t.code} /> : <SkeletonBar className={CODE_BOX} />}
        <ol className="list-decimal pl-5 text-xs">{t.scanSteps.map((line) => <li key={line}>{line}</li>)}</ol>
        <p className={cn(QUIET, "hidden pointer-coarse:block")}>{t.otherScreen}</p>
        {problem}
        {cancelButton(cancel)}
      </>
    );
  } else if (state.step === "password") {
    body = (
      <form onSubmit={sendPassword} className="flex min-w-0 flex-col gap-2">
        <label className="flex min-w-0 flex-col gap-1">
          <span className="text-sm font-medium">{t.password}</span>
          {state.hint && <span className={QUIET}>{t.hint(state.hint)}</span>}
          <Input ref={(el) => { secret.current = el; first.current = el; }} type="password" name="password" autoComplete="current-password"
            aria-label={t.passwordName} aria-invalid={wrong} readOnly={busy} />
        </label>
        {wrong && !busy && <p className={BAD}>{t.wrong}</p>}
        {problem}
        <div className={cn("flex flex-wrap items-center justify-between gap-2", TAP_ROW)}>
          {cancelButton(cancel)}
          <Button type="submit" size="sm" busy={busy && "run"}>{t.go}</Button>
        </div>
      </form>
    );
  } else if (state.step === "trouble") {
    const again = state.why === "vault" || state.why === "failed";
    body = (
      <>
        <p ref={takeFirst} tabIndex={-1} className="focus-ring rounded-sm text-xs">{trouble}</p>
        <div className={cn("flex flex-wrap items-center gap-2", TAP_ROW)}>
          {again && (
            <Button ref={takeFirst} type="button" variant="outline" size="xs" className={TAP} busy={pending && "run"}
              onClick={() => void run(t.link, () => onLink({}))}>{t.retry}</Button>
          )}
          {cancelButton(cancel, !again)}
        </div>
        {problem}
      </>
    );
  }

  return (
    <div data-drive="private" className="flex min-w-0 flex-col gap-2 [overflow-wrap:anywhere]">
      <p aria-live="polite" className="sr-only">{spoken}</p>
      {body}
    </div>
  );
}

/** The first two things to do: open Telegram's page, and send its form with these words. The short name is made once per opening. */
function Form({ linkRef }: { linkRef: Ref<HTMLAnchorElement> }) {
  const t = SAY();
  const [short] = useState(shortName);
  return (
    <>
      <li>
        <div className="flex flex-col gap-1.5">
          <p>{t.signIn}</p>
          <a ref={linkRef} href={APPS_URL} target="_blank" rel="noopener noreferrer" className={cn(buttonVariants({ size: "sm" }), "self-start whitespace-normal")}>
            {t.open}<ExternalLink aria-hidden />
          </a>
        </div>
      </li>
      <li>
        <div className="flex flex-col gap-1.5">
          <p>{t.form}</p>
          <dl className="flex flex-col gap-1 max-sm:gap-3 pointer-coarse:gap-3">
            <Word name={t.title} value={APP_TITLE} />
            <Word name={t.short} value={short} />
            <Word name={t.platform} value={PLATFORM} />
          </dl>
          <p>{t.create}</p>
          <p className="text-muted-foreground">{t.already}</p>
        </div>
      </li>
    </>
  );
}

function Word({ name, value }: { name: string; value: string }) {
  const t = SAY();
  const [copied, setCopied] = useState<boolean | null>(null);
  const copy = () => void copyText(value).then(() => setCopied(true), (e: unknown) => {
    console.warn(`chats connect: copying "${name}" failed: ${whyFailed(e)}`);
    setCopied(false);
  });
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs">
      <dt className="w-20 shrink-0 text-muted-foreground">{name}</dt>
      <dd className="min-w-0 flex-1 select-all font-mono">{value}</dd>
      <dd>
        <Button type="button" variant="ghost" size="icon-xs" className={TAP} aria-label={copied ? t.copied(name) : t.copy(name)} title={t.copy(name)} onClick={copy}>
          {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
        </Button>
      </dd>
      {copied === false && <dd className={cn(BAD, "w-full")}>{t.notCopied}</dd>}
    </div>
  );
}

/** The sign-in code, drawn only: the address it holds is never written into the page. */
function Code({ url, label }: { url: string; label: string }) {
  const { size, d } = useMemo(() => qrPath(url), [url]);
  return (
    <svg role="img" aria-label={label} viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" className={cn(CODE_BOX, "bg-white p-2")}>
      <path d={d} fill="#000" />
    </svg>
  );
}
