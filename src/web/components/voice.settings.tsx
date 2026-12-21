import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { SELECT } from "@/components/budget.panel.tsx";
import { Switch } from "@/components/claude.ui.tsx";
import { SettingGroup } from "@/components/settings.generic.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Fold } from "@/components/ui/fold.tsx";
import { Input } from "@/components/ui/input.tsx";
import { BLOCKED_TEXT, browserVoiceOn, playClipHere, PREF_EVENT, setBrowserVoice, soundBlocked } from "@/lib/voice.browser.ts";
import {
  AUTO_MODEL, canSpeak, PREVIEW_GAP_MS, previewVoice, problemWords, putVoiceSetting, statusLines, summaryLine, useVoice, voiceLabel, WHERE_LABELS,
  type VoiceSettings as Settings, type VoiceTestResult, type VoiceView, type VoiceWhere,
} from "@/lib/voice.client.ts";

// Settings › Voice › Spoken updates: the switch and what it would do now, the voice, Where and Away after; the rare
// switches fold under "More options" and the speech server under "Speech server". Keys live in Speech providers.

const ROW = "flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6";
const AWAY_MIN = 1;
const AWAY_MAX = 120;
const ENABLED_LABEL = "Speak updates when I'm away";
/** statusLines rows already said by the summary line: only "Last spoke" and "Last problem" are shown under it. */
const SAID_BY_SUMMARY = new Set(["Status", "Speaks now"]);

function Row({ label, hint, spot, children }: { label: string; hint?: ReactNode; spot?: string; children: ReactNode }) {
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

/** The Spoken updates rows. Pure; the page owns the data and the writes. */
export function VoiceRows({ view, now, disabled, message, browser, onSet, onPreview = () => {}, previewing = null }: {
  view: VoiceView; now: number; disabled: boolean; message?: { tone: "ok" | "bad"; text: string } | null;
  /** This browser's own switch (not a config key) and whether it blocked sound. */
  browser: { on: boolean; blocked: boolean; set: (on: boolean) => void };
  onSet: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
  /** Plays a short sample of one voice in this browser; `previewing` is the one being made. */
  onPreview?: (voice: string) => void; previewing?: string | null;
}) {
  const { settings: s, status } = view;
  const speaks = canSpeak(view);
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
  const facts = status && running ? statusLines(status, now, s.whenPresent, speaks).filter((l) => !SAID_BY_SUMMARY.has(l.label)) : [];
  const summary = summaryLine(view, browser.on);
  const commitAway = () => {
    const n = Math.round(Number(away));
    if (!Number.isFinite(n) || n < AWAY_MIN || n > AWAY_MAX) { setAway(String(s.awayMin)); return; }
    if (n !== s.awayMin) onSet("awayMin", n);
  };
  return (
    <>
      <div className="flex flex-col gap-2 px-4 py-3" data-spot="voice-enabled">
        <div className="flex items-center justify-between gap-4">
          <span className="min-w-0 text-sm font-medium text-foreground">{ENABLED_LABEL}</span>
          <SwitchRow on={s.enabled} label={ENABLED_LABEL} disabled={disabled} onToggle={() => onSet("enabled", !s.enabled)} />
        </div>
        <p role="status" className={summary.ok ? "text-sm text-foreground" : "text-sm text-muted-foreground"}>{summary.text}</p>
        {facts.length > 0 && (
          <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            {facts.map((l) => <span key={l.label} className={l.bad ? "min-w-0 break-words text-tone-danger-fg" : "min-w-0 break-words"}>{l.label}: {l.value}</span>)}
          </p>
        )}
      </div>
      <div className="flex flex-col gap-2 px-4 py-3">
        <span id={voiceId} className="text-sm font-medium text-foreground">Voice</span>
        <div role="radiogroup" aria-labelledby={voiceId} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {voiceChoices.map((v) => (
            <div key={v} className="flex min-h-11 min-w-0 items-center gap-1 rounded-md border px-2">
              <label className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm">
                <input type="radio" name={voiceId} value={v} checked={s.voice === v} disabled={disabled} onChange={() => onSet("voice", v)} />
                {voiceLabel(v)}
              </label>
              <Button type="button" variant="ghost" size="sm" className="size-11 shrink-0 p-0" aria-label={`Preview ${voiceLabel(v)}`} title={`Preview ${voiceLabel(v)}`}
                disabled={disabled || !speaks || !running || previewing !== null} onClick={() => onPreview(v)}>{previewing === v ? "…" : "▶"}</Button>
            </div>
          ))}
        </div>
        {message && <p role={message.tone === "bad" ? "alert" : "status"} className={message.tone === "bad" ? "min-w-0 break-words text-sm text-tone-danger-fg" : "min-w-0 break-words text-sm text-muted-foreground"}>{message.text}</p>}
      </div>
      <div className="grid grid-cols-1 gap-3 px-4 py-3 sm:grid-cols-2 sm:gap-6">
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={whereId} className="text-sm font-medium text-foreground">Where</label>
          <select id={whereId} className={SELECT} value={s.where} disabled={disabled} onChange={(e) => onSet("where", e.target.value as VoiceWhere)}>
            {(Object.keys(WHERE_LABELS) as VoiceWhere[]).map((w) => <option key={w} value={w}>{WHERE_LABELS[w]}</option>)}
          </select>
        </div>
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={awayId} className="text-sm font-medium text-foreground">Away after (minutes)</label>
          <Input id={awayId} type="number" inputMode="numeric" min={AWAY_MIN} max={AWAY_MAX} value={away} disabled={disabled} className="max-sm:min-h-11 sm:w-24" onChange={(e) => setAway(e.target.value)} onBlur={commitAway} />
          <span className="text-xs text-muted-foreground">Quiet while you are active; speaks once you have been away this long.</span>
        </div>
      </div>
      <Fold title="More options">
        <Row label="Play voice in this browser" spot="voice-browser" hint="Saved in this browser only. Sound needs one click on the page first.">
          <SwitchRow on={browser.on} label="Play voice in this browser" disabled={false} onToggle={() => browser.set(!browser.on)} />
          {browser.on && browser.blocked && <p role="status" className="text-xs text-tone-danger-fg">{BLOCKED_TEXT}</p>}
        </Row>
        <Row label="Also speak while I'm at the screen" spot="voice-present" hint="Speak updates even when you are using this computer or the dashboard.">
          <SwitchRow on={s.whenPresent} label="Also speak while I'm at the screen" disabled={disabled} onToggle={() => onSet("whenPresent", !s.whenPresent)} />
        </Row>
      </Fold>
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

/** The "Spoken updates" group with its own data; read-only when the dashboard cannot write. VoicePage replaces it (T-770 Group B). */
export function VoiceSettings({ write }: { write: boolean }) {
  const [tick, setTick] = useState(0);
  const { data, error } = useVoice(tick);
  const [local, setLocal] = useState<Settings | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);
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
  /** A clip id in the answer plays here; else the host already played it. */
  const played = (r: VoiceTestResult, ok: string) => {
    if (r.ok && r.id) playClipHere(r.id);
    setMessage(r.ok ? { tone: "ok", text: ok } : { tone: "bad", text: problemWords(r.kind, r.error ?? "The preview did not play") });
  };
  const onPreview = (voice: string) => {
    if (Date.now() - lastPreview.current < PREVIEW_GAP_MS) return;
    lastPreview.current = Date.now();
    setPreviewing(voice); setMessage(null);
    previewVoice(voice).then((r) => played(r, `Playing ${voiceLabel(voice)}.`), (e: unknown) => setMessage({ tone: "bad", text: e instanceof Error ? e.message : String(e) }))
      .finally(() => setPreviewing(null));
  };
  return (
    <SettingGroup title="Spoken updates">
      {view ? <VoiceRows view={view} now={Date.now()} disabled={!write} message={message} browser={browser} onSet={onSet} onPreview={onPreview} previewing={previewing} />
        : error ? <p role="alert" className="px-4 py-3 text-sm text-tone-danger-fg">Couldn't load Spoken updates. {error.message}</p>
        : <p role="status" className="px-4 py-3 text-sm text-muted-foreground">Loading…</p>}
    </SettingGroup>
  );
}
