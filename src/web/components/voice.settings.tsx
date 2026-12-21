import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { SELECT } from "@/components/budget.panel.tsx";
import { Switch } from "@/components/claude.ui.tsx";
import { SettingGroup } from "@/components/settings.generic.tsx";
import { saveTokenField } from "@/components/telegram.steps.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Fold } from "@/components/ui/fold.tsx";
import { Input } from "@/components/ui/input.tsx";
import { BLOCKED_TEXT, browserVoiceOn, playClipHere, PREF_EVENT, setBrowserVoice, soundBlocked } from "@/lib/voice.browser.ts";
import {
  AUTO_MODEL, PREVIEW_GAP_MS, previewVoice, problemWords, putVoiceKey, putVoiceSetting, removeVoiceKey, statusLines, summaryLine, testVoice, useVoice, voiceLabel, WHERE_LABELS,
  type VoiceSettings as Settings, type VoiceTestResult, type VoiceView, type VoiceWhere,
} from "@/lib/voice.client.ts";

const ROW = "flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6";
const AWAY_MIN = 1;
const AWAY_MAX = 120;

function Row({ label, hint, spot, children }: { label: string; hint?: string; spot?: string; children: ReactNode }) {
  return (
    <div className={ROW} data-spot={spot}>
      <div className="flex min-w-0 flex-col gap-0.5"><span className="text-sm font-medium text-foreground">{label}</span>{hint && <span className="text-xs text-muted-foreground">{hint}</span>}</div>
      <div className="min-w-0 sm:max-w-[60%]">{children}</div>
    </div>
  );
}

/** A text field saved when it loses focus and only if it changed. */
function TextRow({ label, hint, value, disabled, placeholder, onSave }: { label: string; hint?: string; value: string; disabled: boolean; placeholder?: string; onSave: (v: string) => void }) {
  const id = useId();
  const [text, setText] = useState(value);
  const [seen, setSeen] = useState(value);
  if (value !== seen) { setSeen(value); setText(value); }
  return (
    <div className={ROW}>
      <div className="flex min-w-0 flex-col gap-0.5"><label htmlFor={id} className="text-sm font-medium text-foreground">{label}</label>{hint && <span className="text-xs text-muted-foreground">{hint}</span>}</div>
      <Input id={id} value={text} disabled={disabled} placeholder={placeholder} className="sm:w-72" onChange={(e) => setText(e.target.value)}
        onBlur={() => { if (text !== value) onSave(text); }} />
    </div>
  );
}

/** A switch with its On/Off word; the button is a 44 px tap area on phones. */
function SwitchRow({ on, label, disabled, onToggle }: { on: boolean; label: string; disabled: boolean; onToggle: () => void }) {
  return (
    <div className="flex items-center gap-2 text-sm">
      <Switch on={on} label={label} busy={disabled} onToggle={onToggle} />
      <span className="text-muted-foreground">{on ? "On" : "Off"}</span>
    </div>
  );
}

/** The speech server key: a masked field saved into the secret vault; the saved key is never shown again. */
function KeyRow({ saved, disabled, onChanged }: { saved: boolean; disabled: boolean; onChanged: () => void }) {
  // Uncontrolled: React would mirror a controlled value into the `value` attribute, putting the key in the DOM.
  const input = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const showField = !saved || replacing;
  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  async function submit(e: FormEvent) {
    e.preventDefault();
    const key = input.current?.value.trim() ?? "";
    if (!key) return;
    setBusy(true); setError(null);
    try {
      await saveTokenField(input.current, key, putVoiceKey);
      setFilled(false); setReplacing(false); onChanged();
    } catch (err) { fail(err); } finally { setBusy(false); }
  }
  async function remove() {
    setBusy(true); setError(null);
    try { await removeVoiceKey(); setReplacing(false); onChanged(); } catch (err) { fail(err); } finally { setBusy(false); }
  }
  return (
    <div className={ROW} data-spot="voice-key">
      <div className="flex min-w-0 flex-col gap-0.5">
        <label htmlFor={id} className="text-sm font-medium text-foreground">Speech server key</label>
        <span className="text-xs text-muted-foreground">Saved on this computer and never shown again.</span>
      </div>
      <div className="flex min-w-0 flex-col gap-2 sm:max-w-[60%]">
        {saved && !replacing && (
          <div className="flex flex-wrap items-center gap-2">
            <span role="status" className="text-sm text-tone-success-fg">Key saved</span>
            <Button type="button" variant="outline" size="sm" className="max-sm:min-h-11" disabled={disabled || busy} onClick={() => setReplacing(true)}>Replace</Button>
            <Button type="button" variant="outline" size="sm" className="max-sm:min-h-11" disabled={disabled || busy} onClick={() => void remove()}>Remove</Button>
          </div>
        )}
        {showField && (
          <form className="flex flex-col gap-2 sm:flex-row" onSubmit={submit}>
            <Input ref={input} id={id} type="password" autoComplete="off" spellCheck={false} disabled={disabled || busy} placeholder="Paste the key"
              onChange={(e) => setFilled(e.target.value.trim() !== "")} />
            <div className="flex shrink-0 gap-2">
              <Button type="submit" size="sm" className="max-sm:min-h-11" disabled={disabled || busy || !filled}>{busy ? "Saving…" : "Save"}</Button>
              {replacing && <Button type="button" variant="outline" size="sm" className="max-sm:min-h-11" disabled={busy} onClick={() => setReplacing(false)}>Cancel</Button>}
            </div>
          </form>
        )}
        {error && <p role="alert" className="break-words text-xs text-tone-danger-fg">{error}</p>}
      </div>
    </div>
  );
}

/** The Manager voice rows: what it does now, then the controls. Pure; the host-bound wrapper is VoiceSettings. */
export function VoiceRows({ view, now, disabled, message, testing, browser, onSet, onTest, onPreview = () => {}, previewing = null, onKeyChanged = () => {} }: {
  view: VoiceView; now: number; disabled: boolean; message?: { tone: "ok" | "bad"; text: string } | null; testing?: boolean; onKeyChanged?: () => void;
  /** This browser's own switch (not a config key) and whether it blocked sound. */
  browser: { on: boolean; blocked: boolean; set: (on: boolean) => void };
  onSet: <K extends keyof Settings>(key: K, value: Settings[K]) => void; onTest: () => void;
  /** Plays a short sample of one voice in this browser; `previewing` is the one being made. */
  onPreview?: (voice: string) => void; previewing?: string | null;
}) {
  const { settings: s, status } = view;
  const keySaved = view.keySaved ?? status?.token ?? false;
  const running = status !== null && status.running !== false;
  const whereId = useId();
  const voiceId = useId();
  const modelId = useId();
  const awayId = useId();
  const [away, setAway] = useState(String(s.awayMin));
  const [awaySeen, setAwaySeen] = useState(s.awayMin);
  if (s.awayMin !== awaySeen) { setAwaySeen(s.awayMin); setAway(String(s.awayMin)); }
  const voices = status?.voices?.length ? status.voices : [s.voice];
  const voiceChoices = voices.includes(s.voice) ? voices : [s.voice, ...voices];
  const models = status?.models ?? [];
  const modelChoices = s.model === AUTO_MODEL || models.includes(s.model) ? models : [s.model, ...models];
  const now1 = status && running ? statusLines(status, now, s.whenPresent, s.telegram) : [];
  const summary = summaryLine(view, browser.on);
  const commitAway = () => {
    const n = Math.round(Number(away));
    if (!Number.isFinite(n) || n < AWAY_MIN || n > AWAY_MAX) { setAway(String(s.awayMin)); return; }
    if (n !== s.awayMin) onSet("awayMin", n);
  };
  return (
    <>
      <div className="flex flex-col gap-2 px-4 py-3">
        <p role="status" className={summary.ok ? "text-sm font-medium text-foreground" : "text-sm font-medium text-muted-foreground"}>{summary.text}</p>
        {now1.length > 0 && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            {now1.map((l) => <div key={l.label} className="contents"><dt className="text-muted-foreground">{l.label}</dt><dd className={l.bad ? "min-w-0 break-words text-tone-danger-fg" : "min-w-0 break-words"}>{l.value}</dd></div>)}
          </dl>
        )}
      </div>
      <KeyRow saved={keySaved} disabled={disabled} onChanged={onKeyChanged} />
      <Row label="Speak updates" spot="voice-enabled" hint="A short spoken note when a manager is done or needs you.">
        <SwitchRow on={s.enabled} label="Speak updates" disabled={disabled} onToggle={() => onSet("enabled", !s.enabled)} />
      </Row>
      <div className={ROW}>
        <label htmlFor={whereId} className="text-sm font-medium text-foreground">Where</label>
        <select id={whereId} className={SELECT} value={s.where} disabled={disabled} onChange={(e) => onSet("where", e.target.value as VoiceWhere)}>
          {(Object.keys(WHERE_LABELS) as VoiceWhere[]).filter((w) => w !== "telegram" || s.telegram || s.where === "telegram").map((w) => <option key={w} value={w}>{WHERE_LABELS[w]}</option>)}
        </select>
      </div>
      <Row label="Play voice in this browser" spot="voice-browser" hint="Saved in this browser only. Sound needs one click on the page first.">
        <SwitchRow on={browser.on} label="Play voice in this browser" disabled={false} onToggle={() => browser.set(!browser.on)} />
        {browser.on && browser.blocked && <p role="status" className="text-xs text-tone-danger-fg">{BLOCKED_TEXT}</p>}
      </Row>
      <Row label="Also speak while I'm at the screen" spot="voice-present" hint="Speak updates even when you are using this computer or the dashboard.">
        <SwitchRow on={s.whenPresent} label="Also speak while I'm at the screen" disabled={disabled} onToggle={() => onSet("whenPresent", !s.whenPresent)} />
      </Row>
      <Row label="Send voice notes on Telegram" spot="voice-telegram" hint="When you are away and no browser or this computer can play it, send the update as a Telegram voice note.">
        <SwitchRow on={s.telegram} label="Send voice notes on Telegram" disabled={disabled} onToggle={() => onSet("telegram", !s.telegram)} />
      </Row>
      <div className={ROW}>
        <div className="flex min-w-0 flex-col gap-0.5"><label htmlFor={awayId} className="text-sm font-medium text-foreground">Away after (minutes)</label><span className="text-xs text-muted-foreground">It stays quiet while you are active, then speaks once you have been away this long.</span></div>
        <Input id={awayId} type="number" inputMode="numeric" min={AWAY_MIN} max={AWAY_MAX} value={away} disabled={disabled} className="sm:w-24" onChange={(e) => setAway(e.target.value)} onBlur={commitAway} />
      </div>
      <div className="flex flex-col gap-2 px-4 py-3">
        <span id={voiceId} className="text-sm font-medium text-foreground">Voice</span>
        <div role="radiogroup" aria-labelledby={voiceId} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {voiceChoices.map((v) => (
            <div key={v} className="flex min-h-11 items-center gap-1 rounded-md border px-2">
              <label className="flex min-h-11 flex-1 cursor-pointer items-center gap-2 text-sm">
                <input type="radio" name={voiceId} value={v} checked={s.voice === v} disabled={disabled} onChange={() => onSet("voice", v)} />
                {voiceLabel(v)}
              </label>
              <Button type="button" variant="ghost" size="sm" className="size-11 shrink-0 p-0" aria-label={`Preview ${voiceLabel(v)}`} title={`Preview ${voiceLabel(v)}`}
                disabled={disabled || !keySaved || !running || previewing !== null} onClick={() => onPreview(v)}>{previewing === v ? "…" : "▶"}</Button>
            </div>
          ))}
        </div>
      </div>
      <div className="flex flex-col gap-2 px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="outline" data-spot="voice-test" className="max-sm:min-h-11" disabled={disabled || testing || !keySaved || !running} onClick={onTest}>{testing ? "Speaking…" : "Test voice"}</Button>
          {message && <p role={message.tone === "bad" ? "alert" : "status"} className={message.tone === "bad" ? "min-w-0 break-words text-sm text-tone-danger-fg" : "min-w-0 break-words text-sm text-muted-foreground"}>{message.text}</p>}
        </div>
      </div>
      <Fold title="Speech server" spot="voice-server">
        {s.addressProblem && <p role="alert" className="px-4 py-3 text-sm text-tone-danger-fg">{s.addressProblem}</p>}
        <TextRow label="Address" hint="Where the text is turned into speech. The default is nguomong; any OpenAI-compatible speech service works." value={s.baseUrl} disabled={disabled} onSave={(v) => onSet("baseUrl", v)} />
        <div className={ROW}>
          <div className="flex min-w-0 flex-col gap-0.5"><label htmlFor={modelId} className="text-sm font-medium text-foreground">Model</label><span className="text-xs text-muted-foreground">Automatic picks the speech model the server offers.</span></div>
          <select id={modelId} className={SELECT} value={s.model} disabled={disabled} onChange={(e) => onSet("model", e.target.value)}>
            <option value={AUTO_MODEL}>{status?.model && s.model === AUTO_MODEL ? `Automatic (${status.model})` : "Automatic"}</option>
            {modelChoices.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </div>
        <TextRow label="Language" hint="Empty follows the language managers write to you in." value={s.lang ?? ""} placeholder="Same as managers" disabled={disabled} onSave={(v) => onSet("lang", v.trim() === "" ? null : v.trim())} />
      </Fold>
    </>
  );
}

/** The "Manager voice" group of Settings › Notifications; read-only when the dashboard cannot write. */
export function VoiceSettings({ write }: { write: boolean }) {
  const [tick, setTick] = useState(0);
  const { data, error } = useVoice(tick);
  const [local, setLocal] = useState<Settings | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const view = data && { ...data, settings: local ?? data.settings };
  const [, redraw] = useState(0);
  useEffect(() => { // the switch and a blocked sound change outside React state
    const again = () => redraw((n) => n + 1);
    window.addEventListener(PREF_EVENT, again);
    return () => window.removeEventListener(PREF_EVENT, again);
  }, []);
  const browser = { on: browserVoiceOn(), blocked: soundBlocked(), set: setBrowserVoice };
  const onSet = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    putVoiceSetting(key, value).then((r) => { setLocal(r.settings); setMessage(null); setTick((t) => t + 1); }, (e: unknown) => setMessage({ tone: "bad", text: e instanceof Error ? e.message : String(e) }));
  };
  const [previewing, setPreviewing] = useState<string | null>(null);
  const lastPreview = useRef(0);
  const failed = (e: unknown) => setMessage({ tone: "bad", text: e instanceof Error ? e.message : String(e) });
  /** A clip id in the answer plays here; else the host already played it. */
  const played = (r: VoiceTestResult, ok: string, otherwise: string) => {
    if (r.ok && r.id) playClipHere(r.id);
    setMessage(r.ok ? { tone: "ok", text: ok } : { tone: "bad", text: problemWords(r.kind, r.error ?? otherwise) });
  };
  const onTest = () => {
    setTesting(true); setMessage(null);
    const here = browserVoiceOn(); // this tab plays when its switch is on; else this computer
    testVoice(here ? "here" : "computer").then((r) => played(r, here ? "Spoke a test sentence in this browser." : "Spoke a test sentence on this computer.", "The test did not play"), failed)
      .finally(() => { setTesting(false); setTick((t) => t + 1); });
  };
  const onPreview = (voice: string) => {
    if (Date.now() - lastPreview.current < PREVIEW_GAP_MS) return;
    lastPreview.current = Date.now();
    setPreviewing(voice); setMessage(null);
    previewVoice(voice).then((r) => played(r, `Playing ${voiceLabel(voice)}.`, "The preview did not play"), failed).finally(() => setPreviewing(null));
  };
  return (
    <SettingGroup title="Manager voice">
      {view ? <VoiceRows view={view} now={Date.now()} disabled={!write} message={message} testing={testing} browser={browser} onSet={onSet} onTest={onTest} onPreview={onPreview} previewing={previewing} onKeyChanged={() => setTick((t) => t + 1)} />
        : error ? <p role="alert" className="px-4 py-3 text-sm text-tone-danger-fg">Couldn't load Manager voice. {error.message}</p>
        : <p role="status" className="px-4 py-3 text-sm text-muted-foreground">Loading…</p>}
    </SettingGroup>
  );
}
