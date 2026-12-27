import { useEffect, useState } from "react";
import { Check, Lock, TriangleAlert, WifiOff } from "lucide-react";
import { LineMark } from "@/components/settings.mark.tsx";
import type { BotInfo } from "../../telegram/telegram.types.ts";
import type { TelegramStatus } from "../../telegram/telegram.verbs.types.ts";
import { SecretStoreNote } from "@/components/secret.store.note.tsx";
import { PairStep, TestStep } from "@/components/telegram.pair.tsx";
import { TelegramPrefs } from "@/components/telegram.prefs.tsx";
import { TelegramRemotes } from "@/components/telegram.remotes.tsx";
import { TelegramScreenshots } from "@/components/telegram.screenshots.tsx";
import { BotFatherStep, BotStep, TokenStep } from "@/components/telegram.steps.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { STEP_TITLES, stepOf, useTelegram, type WizardStep } from "@/lib/telegram.client.ts";
import { words } from "../../lang/lang.ts";

// Settings › Telegram: the five-step setup wizard, then the everyday settings. The step comes from the server's state (GET
// /api/telegram), so a reload resumes where the owner left off; only "go back" and "just saved" live in the page.

/** How often the page asks for news while it waits for the owner to tap Start in Telegram. */
export const PAIR_POLL_MS = 3000;
const STEPS: readonly WizardStep[] = [1, 2, 3, 4, 5];

const SAY = words(
  {
    steps: "Telegram setup steps", done: "(done)", step: (n: number, title: string) => `Step ${n}: ${title}`,
    failed: "Couldn't load Telegram.", loading: "Loading…",
    hostDown: "The claude-manager host isn't running. Start it from the Managers page to set up Telegram.",
    readOnly: "This dashboard is read-only; change Telegram on the computer that runs claude-manager.",
    conflict: "Another program or computer is reading this bot's messages. Stop it, or create a separate bot for this computer.",
    dead: "Telegram no longer accepts the saved token (revoked). Paste a new one from BotFather.",
    unreadable: "The saved token couldn't be read from the secret store in time. Unlock the keychain, reload, or paste the token again.",
    otherBot: "Use a different bot",
  },
  {
    steps: "Langkah penyiapan Telegram", done: "(selesai)", step: (n: number, title: string) => `Langkah ${n}: ${title}`,
    failed: "Telegram tidak bisa dimuat.", loading: "Memuat…",
    hostDown: "Host claude-manager tidak berjalan. Jalankan dari halaman Managers untuk menyiapkan Telegram.",
    readOnly: "Dashboard ini hanya bisa dibaca; ubah Telegram di komputer yang menjalankan claude-manager.",
    conflict: "Program atau komputer lain sedang membaca pesan bot ini. Hentikan, atau buat bot terpisah untuk komputer ini.",
    dead: "Telegram tidak lagi menerima token yang tersimpan (sudah dicabut). Tempel token baru dari BotFather.",
    unreadable: "Token tersimpan tidak sempat terbaca dari penyimpanan rahasia. Buka kunci keychain, muat ulang, atau tempel token lagi.",
    otherBot: "Pakai bot lain",
  },
);

/** The stepper: done steps ticked, the current one marked for screen readers. */
export function Stepper({ step }: { step: WizardStep }) {
  const t = SAY();
  const titles = STEP_TITLES();
  return (
    <ol aria-label={t.steps} className="flex flex-wrap gap-x-4 gap-y-1">
      {STEPS.map((n) => (
        <li key={n} aria-current={n === step ? "step" : undefined} className={cn("flex items-center gap-1.5 text-xs", n === step ? "font-medium text-foreground" : "text-muted-foreground")}>
          <span className={cn("flex size-5 items-center justify-center rounded-full border text-[11px]", n < step && "border-tone-success-fg text-tone-success-fg", n === step && "border-foreground")}>
            {n < step ? <Check aria-hidden className="size-3" /> : n}
          </span>
          {titles[n]}{n < step && <span className="sr-only"> {t.done}</span>}
        </li>
      ))}
    </ol>
  );
}

/** The body of one step. */
function StepBody({ step, status, saved, write, now, go, reload, setStatus, onSaved }: {
  step: WizardStep; status: TelegramStatus; saved: { bot: BotInfo; leaked: boolean } | null; write: boolean; now: number;
  go: (s: WizardStep | null) => void; reload: () => void; setStatus: (s: TelegramStatus) => void; onSaved: (bot: BotInfo, leaked: boolean) => void;
}) {
  switch (step) {
    case 1: return <BotFatherStep onNext={() => go(2)} />;
    case 2: return <TokenStep disabled={!write} onSaved={onSaved} onBack={status.tokenState === "ok" ? () => go(null) : () => go(1)} />;
    case 3: {
      const bot = saved?.bot ?? status.bot;
      return bot ? <BotStep bot={bot} leaked={saved?.leaked ?? false} onNext={() => go(4)} /> : <TokenStep disabled={!write} onSaved={onSaved} />;
    }
    case 4: return <PairStep status={status} disabled={!write} onChange={(s) => { setStatus(s); reload(); }} />;
    case 5: return <TestStep status={status} disabled={!write} now={now} onSent={reload} />;
  }
}

/** The whole Telegram block of Settings › Managers. `write`: a writable dashboard. */
export function TelegramWizard({ write }: { write: boolean }) {
  const [tick, setTick] = useState(0);
  const [manual, setManual] = useState<WizardStep | null>(null);
  const [saved, setSaved] = useState<{ bot: BotInfo; leaked: boolean } | null>(null);
  const [override, setOverride] = useState<TelegramStatus | null>(null);
  const view = useTelegram(tick);
  const reload = () => { setOverride(null); setTick((t) => t + 1); };
  const status = override ?? view.data?.status ?? null;
  const waiting = status !== null && status.pair !== null && status.owner === null;
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => setTick((n) => n + 1), PAIR_POLL_MS);
    return () => clearInterval(t);
  }, [waiting]);

  const t = SAY();
  if (!view.data) {
    return view.error
      ? <p role="alert" className="text-sm text-tone-danger-fg"><LineMark icon={TriangleAlert} />{t.failed} {view.error.message}</p>
      : <p role="status" className="text-sm text-muted-foreground">{t.loading}</p>;
  }
  if (!status) return <p role="status" className="text-sm text-muted-foreground"><LineMark icon={WifiOff} />{t.hostDown}</p>;
  const step = manual ?? stepOf(status);
  const go = (s: WizardStep | null) => { setManual(s); if (s === null) { setSaved(null); reload(); } };
  const onSaved = (bot: BotInfo, leaked: boolean) => { setSaved({ bot, leaked }); setManual(3); reload(); };
  const setup = step < 5 || manual !== null;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {!write && <p className="text-xs text-fg-subtle"><LineMark icon={Lock} small />{t.readOnly}</p>}
      {status.conflict && <p role="alert" className="text-sm text-tone-warning-fg"><LineMark icon={TriangleAlert} />{t.conflict}</p>}
      {status.tokenState === "dead" && <p role="alert" className="text-sm text-tone-danger-fg"><LineMark icon={TriangleAlert} />{t.dead}</p>}
      {status.tokenState === "unreadable" && <p role="alert" className="text-sm text-tone-warning-fg"><LineMark icon={TriangleAlert} />{t.unreadable}</p>}
      <SecretStoreNote store={status.secretStore} />
      <Stepper step={step} />
      <section aria-label={t.step(step, STEP_TITLES()[step])} className="flex flex-col gap-3">
        <h3 className="text-sm font-medium text-foreground">{step}. {STEP_TITLES()[step]}</h3>
        <StepBody step={step} status={status} saved={saved} write={write} now={Date.now()} go={go} reload={reload} setStatus={setOverride} onSaved={onSaved} />
      </section>
      {step === 4 && manual === null && write && <div><Button type="button" variant="ghost" size="sm" onClick={() => setManual(2)}>{t.otherBot}</Button></div>}
      {!setup && status.owner && view.data.settings && (
        <TelegramPrefs status={status} settings={view.data.settings} disabled={!write} onChange={reload} onReplaceToken={() => setManual(2)} />
      )}
      {!setup && status.owner && view.data.settings && <TelegramScreenshots settings={view.data.settings} disabled={!write} onChange={reload} />}
      {((!setup && status.owner) || status.remoteLinks.length > 0) && <TelegramRemotes status={status} disabled={!write} onChange={reload} />}
    </div>
  );
}
