import { useEffect, useId, useState, type ReactNode } from "react";
import { SELECT } from "@/components/budget.panel.tsx";
import { SettingGroup } from "@/components/settings.generic.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { BLOCKED_TEXT, browserVoiceOn, PREF_EVENT, setBrowserVoice, soundBlocked } from "@/lib/voice.browser.ts";
import {
  putVoiceSetting, statusLines, testVoice, useVoice, VOICE_TOKEN_CLI, VOICE_WAITING_TEXT, WHERE_LABELS,
  type VoiceSettings as Settings, type VoiceView, type VoiceWhere,
} from "@/lib/voice.client.ts";

const ROW = "flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6";
const AWAY_MIN = 1;
const AWAY_MAX = 120;

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className={ROW}>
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

/** The Manager voice rows: what it does now, then the controls. Pure; the host-bound wrapper is VoiceSettings. */
export function VoiceRows({ view, now, disabled, message, testing, browser, onSet, onTest }: {
  view: VoiceView; now: number; disabled: boolean; message?: { tone: "ok" | "bad"; text: string } | null; testing?: boolean;
  /** This browser's own switch (not a config key) and whether it blocked sound. */
  browser: { on: boolean; blocked: boolean; set: (on: boolean) => void };
  onSet: <K extends keyof Settings>(key: K, value: Settings[K]) => void; onTest: () => void;
}) {
  const { settings: s, status } = view;
  const whereId = useId();
  const voiceId = useId();
  const awayId = useId();
  const [away, setAway] = useState(String(s.awayMin));
  const [awaySeen, setAwaySeen] = useState(s.awayMin);
  if (s.awayMin !== awaySeen) { setAwaySeen(s.awayMin); setAway(String(s.awayMin)); }
  const voices = status?.voices?.length ? status.voices : [s.voice];
  const voiceChoices = voices.includes(s.voice) ? voices : [s.voice, ...voices];
  const now1 = status ? statusLines(status, now) : [];
  const commitAway = () => {
    const n = Math.round(Number(away));
    if (!Number.isFinite(n) || n < AWAY_MIN || n > AWAY_MAX) { setAway(String(s.awayMin)); return; }
    if (n !== s.awayMin) onSet("awayMin", n);
  };
  return (
    <>
      <div className="flex flex-col gap-2 px-4 py-3">
        {status ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            {now1.map((l) => <div key={l.label} className="contents"><dt className="text-muted-foreground">{l.label}</dt><dd className={l.bad ? "min-w-0 break-words text-tone-danger-fg" : "min-w-0 break-words"}>{l.value}</dd></div>)}
          </dl>
        ) : <p role="status" className="text-sm text-muted-foreground">{VOICE_WAITING_TEXT}</p>}
        {status && !status.token && <p className="text-xs text-muted-foreground">Run <code className="rounded bg-muted px-1 py-0.5 font-mono">{VOICE_TOKEN_CLI}</code> in a terminal to store the speech token.</p>}
      </div>
      <Row label="Speak updates" hint="A short spoken note when a manager is done or needs you.">
        <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" role="switch" className="size-5" checked={s.enabled} disabled={disabled} onChange={(e) => onSet("enabled", e.target.checked)} />
          {s.enabled ? "On" : "Off"}
        </label>
      </Row>
      <div className={ROW}>
        <label htmlFor={whereId} className="text-sm font-medium text-foreground">Where</label>
        <select id={whereId} className={SELECT} value={s.where} disabled={disabled} onChange={(e) => onSet("where", e.target.value as VoiceWhere)}>
          {(Object.keys(WHERE_LABELS) as VoiceWhere[]).map((w) => <option key={w} value={w}>{WHERE_LABELS[w]}</option>)}
        </select>
      </div>
      <Row label="Play voice in this browser" hint="Saved in this browser only. Sound needs one click on the page first.">
        <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" role="switch" className="size-5" checked={browser.on} onChange={(e) => browser.set(e.target.checked)} />
          {browser.on ? "On" : "Off"}
        </label>
        {browser.on && browser.blocked && <p role="status" className="text-xs text-tone-danger-fg">{BLOCKED_TEXT}</p>}
      </Row>
      <div className={ROW}>
        <div className="flex min-w-0 flex-col gap-0.5"><label htmlFor={awayId} className="text-sm font-medium text-foreground">Away after (minutes)</label><span className="text-xs text-muted-foreground">It stays quiet while you are active, then speaks once you have been away this long.</span></div>
        <Input id={awayId} type="number" inputMode="numeric" min={AWAY_MIN} max={AWAY_MAX} value={away} disabled={disabled} className="sm:w-24" onChange={(e) => setAway(e.target.value)} onBlur={commitAway} />
      </div>
      <div className={ROW}>
        <label htmlFor={voiceId} className="text-sm font-medium text-foreground">Voice</label>
        <select id={voiceId} className={SELECT} value={s.voice} disabled={disabled} onChange={(e) => onSet("voice", e.target.value)}>
          {voiceChoices.map((v) => <option key={v} value={v}>{v}</option>)}
        </select>
      </div>
      <div className="flex flex-col gap-2 px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="outline" className="max-sm:min-h-11" disabled={disabled || testing || !status} onClick={onTest}>{testing ? "Speaking…" : "Test voice"}</Button>
          {message && <p role={message.tone === "bad" ? "alert" : "status"} className={message.tone === "bad" ? "min-w-0 break-words text-sm text-tone-danger-fg" : "min-w-0 break-words text-sm text-muted-foreground"}>{message.text}</p>}
        </div>
      </div>
      <details className="group">
        <summary className="flex min-h-11 cursor-pointer items-center px-4 text-[13px] font-medium text-muted-foreground focus-ring-inset">Advanced</summary>
        <div className="flex flex-col divide-y border-t">
          <TextRow label="Speech server" hint="Where the text is turned into speech." value={s.baseUrl} disabled={disabled} onSave={(v) => onSet("baseUrl", v)} />
          <TextRow label="Model" value={s.model} disabled={disabled} onSave={(v) => onSet("model", v)} />
          <TextRow label="Language" hint="Empty follows the language managers write to you in." value={s.lang ?? ""} placeholder="Same as managers" disabled={disabled} onSave={(v) => onSet("lang", v.trim() === "" ? null : v.trim())} />
        </div>
      </details>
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
  const onTest = () => {
    setTesting(true); setMessage(null);
    testVoice().then((r) => setMessage(r.ok ? { tone: "ok", text: "Spoke a test sentence." } : { tone: "bad", text: "The test did not play. See the last problem above." }), (e: unknown) => setMessage({ tone: "bad", text: e instanceof Error ? e.message : String(e) }))
      .finally(() => { setTesting(false); setTick((t) => t + 1); });
  };
  return (
    <SettingGroup title="Manager voice">
      {view ? <VoiceRows view={view} now={Date.now()} disabled={!write} message={message} testing={testing} browser={browser} onSet={onSet} onTest={onTest} />
        : error ? <p role="alert" className="px-4 py-3 text-sm text-tone-danger-fg">Couldn't load Manager voice. {error.message}</p>
        : <p role="status" className="px-4 py-3 text-sm text-muted-foreground">Loading…</p>}
    </SettingGroup>
  );
}
