import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { SettingGroup } from "@/components/settings.generic.tsx";
import { SpeechProviderRows } from "@/components/speech.providers.tsx";
import { AbilityRows } from "@/components/voice.abilities.tsx";
import { VoiceRows } from "@/components/voice.settings.tsx";
import { VoiceStatus } from "@/components/voice.status.tsx";
import type { ConfigView } from "@/lib/settings.client.ts";
import { putSpeechAuto, putSpeechOrder, resetListenCheck, speechError, useSpeech, type SpeechView } from "@/lib/speech.client.ts";
import { useTelegram } from "@/lib/telegram.client.ts";
import { abilitiesOf, checkSpeech, claimAutoCheck, keyFixes, runChecks, type CheckLine } from "@/lib/voice.abilities.ts";
import { browserVoiceOn, playClipHere, PREF_EVENT, setBrowserVoice, soundBlocked } from "@/lib/voice.browser.ts";
import {
  PREVIEW_GAP_MS, previewVoice, problemWords, putVoiceSetting, summaryLine, useVoice, voiceLabel,
  type VoiceSettings as Settings, type VoiceTestResult, type VoiceView,
} from "@/lib/voice.client.ts";
import { getReplies } from "@/lib/voice.replies.ts";

// Settings › Voice: the status hero, What voice can do, Speech providers and Spoken updates. Owns the data of all four
// (GET /api/speech, GET /api/voice, one GET /api/voice/replies) and every write; the sections are pure.

type Message = { tone: "ok" | "bad"; text: string };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const hostRunning = (v: VoiceView | undefined) => !!v && !v.hostDown && v.status !== null && v.status.running !== false;
const canRecord = () => typeof MediaRecorder !== "undefined" && typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
const session = () => (typeof sessionStorage === "undefined" ? undefined : sessionStorage);

/** Chats with spoken replies on, read once; null when the host can't say. */
function useRepliesOn(): number | null {
  const [n, setN] = useState<number | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    getReplies(ctrl.signal).then(
      (s) => setN(s ? Object.values(s.web).filter((m) => m.on).length : null),
      (e: unknown) => { if (!ctrl.signal.aborted) console.warn(`voice page: spoken replies could not be read: ${errText(e)}`); },
    );
    return () => ctrl.abort();
  }, []);
  return n;
}

/** This browser's own "play voice here" switch, redrawn when it or a blocked sound changes outside React. */
function useBrowserVoice() {
  const [, redraw] = useState(0);
  useEffect(() => {
    const again = () => redraw((n) => n + 1);
    window.addEventListener(PREF_EVENT, again);
    return () => window.removeEventListener(PREF_EVENT, again);
  }, []);
  return { on: browserVoiceOn(), blocked: soundBlocked(), set: setBrowserVoice };
}

export function VoicePage({ write, config, Anchor }: {
  write: boolean; config: { view: ConfigView | undefined };
  /** Wraps each section in its `?focus=` anchor (settings.sections.tsx `Whole`). */ Anchor: ComponentType<{ id: string; children: ReactNode }>;
}) {
  const [tick, setTick] = useState(0);
  const reload = () => setTick((t) => t + 1);
  const speech = useSpeech(tick);
  const voice = useVoice(tick);
  const repliesOn = useRepliesOn();
  const browser = useBrowserVoice();
  const [localSpeech, setLocalSpeech] = useState<SpeechView | null>(null);
  const [localVoice, setLocalVoice] = useState<Settings | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [checking, setChecking] = useState(false);
  const [lines, setLines] = useState<CheckLine[]>([]);
  const [previewing, setPreviewing] = useState<string | null>(null);
  const lastPreview = useRef(0);
  const view = localSpeech ?? speech.data;
  const voiceView = voice.data && { ...voice.data, settings: localVoice ?? voice.data.settings };
  const telegramOn = config.view?.settings.find((r) => r.key === "telegram.enabled")?.value === true;
  const tgStatus = useTelegram(0).data?.status; // `telegram.enabled` is on by default, even before a bot exists
  const telegramSetUp = tgStatus ? tgStatus.tokenState === "ok" && !!tgStatus.owner : undefined;
  const now = Date.now();

  const fresh = () => { resetListenCheck(); setLocalSpeech(null); reload(); };
  const applySpeech = (p: Promise<SpeechView>) => p.then((v) => { setLocalSpeech(v); setNote(null); }, (e: unknown) => setNote(speechError(e)));
  const onChanged = (text: string | null) => { setNote(text); fresh(); };
  const onSet = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    putVoiceSetting(key, value).then((r) => { setLocalVoice(r.settings); setMessage(null); reload(); }, (e: unknown) => setMessage({ tone: "bad", text: errText(e) }));
  };
  const played = (r: VoiceTestResult, ok: string) => {
    if (r.ok && r.id) playClipHere(r.id);
    setMessage(r.ok ? { tone: "ok", text: ok } : { tone: "bad", text: problemWords(r.kind, r.error ?? "The preview did not play") });
  };
  const onPreview = (v: string) => {
    if (Date.now() - lastPreview.current < PREVIEW_GAP_MS) return;
    lastPreview.current = Date.now();
    setPreviewing(v); setMessage(null);
    previewVoice(v).then((r) => played(r, `Playing ${voiceLabel(v)}.`), (e: unknown) => setMessage({ tone: "bad", text: errText(e) })).finally(() => setPreviewing(null));
  };
  const onTest = () => {
    if (!view) return;
    setChecking(true); setLines([]);
    runChecks(view, hostRunning(voiceView), undefined, setLines).finally(() => { setChecking(false); fresh(); });
  };

  const keyed = !!view?.providers.some((p) => p.keySaved);
  useEffect(() => { // the silent check on opening: badges go Checking… → Working with no click
    if (!write || !keyed || !claimAutoCheck(session(), Date.now())) return;
    setChecking(true);
    checkSpeech().then(
      () => fresh(),
      (e: unknown) => console.warn(`voice page: the check on opening failed: ${speechError(e)}`),
    ).finally(() => setChecking(false));
  }, [write, keyed]); // eslint-disable-line react-hooks/exhaustive-deps -- once the keys are known

  const abilities = view ? abilitiesOf(view, voiceView, { telegramOn, telegramSetUp, repliesOn, canRecord: canRecord(), updatesLine: voiceView ? summaryLine(voiceView, browser.on).text : undefined }) : null;
  const failed = (what: string, e: Error) => <p role="alert" className="px-4 py-3 text-sm text-tone-danger-fg">Couldn't load {what}. {e.message}</p>;
  const loading = <p role="status" className="px-4 py-3 text-sm text-muted-foreground">Loading…</p>;
  return (
    <>
      <Anchor id="voice-status">
        <VoiceStatus view={view} disabled={!write} checking={checking} lines={lines} now={now} onTest={onTest} onChanged={onChanged} />
        {!view && speech.error && <p role="alert" className="mt-2 px-1 text-sm text-tone-danger-fg">Couldn't load voice. {speech.error.message}</p>}
      </Anchor>
      <Anchor id="voice-abilities">
        {abilities && view && <AbilityRows abilities={abilities} disabled={!write} shared={keyFixes(view)} updates={voiceView ? { on: voiceView.settings.enabled, onToggle: () => onSet("enabled", !voiceView.settings.enabled) } : null} />}
      </Anchor>
      <Anchor id="speech-providers">
        <SettingGroup title="Speech providers">
          {view ? <SpeechProviderRows view={view} disabled={!write} note={note} checking={checking} now={now} onAuto={(a) => void applySpeech(putSpeechAuto(a))}
            onOrder={(r, ids) => void applySpeech(putSpeechOrder(r, ids))} onChanged={onChanged} />
            : speech.error ? failed("Speech providers", speech.error) : loading}
        </SettingGroup>
      </Anchor>
      <Anchor id="voice">
        <SettingGroup title="Spoken updates">
          {voiceView ? <VoiceRows view={voiceView} now={now} disabled={!write} message={message} browser={browser} onSet={onSet} onPreview={onPreview} previewing={previewing} />
            : voice.error ? failed("Spoken updates", voice.error) : loading}
        </SettingGroup>
      </Anchor>
    </>
  );
}
