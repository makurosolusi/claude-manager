import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { SettingGroup } from "@/components/settings.generic.tsx";
import { LivePreviewRow } from "@/components/live.preview.row.tsx";
import { BargeInSetting } from "@/components/barge.in.setting.tsx";
import { LeaveTabSetting } from "@/components/leave.tab.setting.tsx";
import { SpeechProviderRows, type CustomWrites } from "@/components/speech.providers.tsx";
import { ROLE_TITLE, RoleSection } from "@/components/speech.role.tsx";
import { AbilityRows } from "@/components/voice.abilities.tsx";
import { SoundCues } from "@/components/voice.cues.tsx";
import { SubtitlesSetting } from "@/components/subtitle.setting.tsx";
import { CompanionSetting } from "@/components/companion.layer.tsx";
import { TextRow, VoiceRows } from "@/components/voice.settings.tsx";
import { ResponseSpeed } from "@/components/voice.speed.tsx";
import { VoiceStatus } from "@/components/voice.status.tsx";
import type { ConfigView } from "@/lib/settings.client.ts";
import { putSpeechAuto, putSpeechOrder, resetListenCheck, speechError, useSpeech, type SpeechRole, type SpeechView } from "@/lib/speech.client.ts";
import { putChoice, putCustomOpen } from "@/lib/speech.models.client.ts";
import { useTelegram } from "@/lib/telegram.client.ts";
import { abilitiesOf, checkSpeech, claimAutoCheck, keyFixes, runChecks, type CheckLine } from "@/lib/voice.abilities.ts";
import { browserVoiceOn, PREF_EVENT, setBrowserVoice, soundBlocked } from "@/lib/voice.browser.ts";
import { putVoiceSetting, summaryLine, useVoice, type VoiceSettings as Settings, type VoiceView } from "@/lib/voice.client.ts";
import { getReplies } from "@/lib/voice.replies.ts";
import { secureHint } from "@/lib/secure.context.ts";

// Settings › Voice: the status hero, What voice can do, Providers, Listening, Speaking and Spoken updates. Owns the data
// (GET /api/speech, GET /api/voice, one GET /api/voice/replies; each role reads its models) and every write.

const ROLES: readonly SpeechRole[] = ["listen", "speak"];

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
  /** A speech write whose answer is the new view: applied, then the models are read again (Using, In use). */
  const viewWrite = (p: Promise<SpeechView>) => p.then((v) => { setLocalSpeech(v); reload(); });
  const custom: CustomWrites = {
    onAddress: (baseUrl) => putVoiceSetting("baseUrl", baseUrl).then((r) => { setLocalVoice(r.settings); fresh(); }),
    onOpen: (open) => viewWrite(putCustomOpen(open)),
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
  const recordHint = secureHint("mic");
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
        {recordHint && <p className="mt-2 px-1 text-xs [overflow-wrap:anywhere] text-muted-foreground">{recordHint}</p>}
      </Anchor>
      <Anchor id="speech-providers">
        <SettingGroup title="Providers">
          {view ? <SpeechProviderRows view={view} disabled={!write} note={note} checking={checking} now={now} onAuto={(a) => void applySpeech(putSpeechAuto(a))}
            onOrder={(r, ids) => void applySpeech(putSpeechOrder(r, ids))} onChanged={onChanged} custom={custom} />
            : speech.error ? failed("Providers", speech.error) : loading}
        </SettingGroup>
      </Anchor>
      {ROLES.map((role) => (
        <Anchor key={role} id={`speech-${role}`}>
          {!view ? <SettingGroup title={ROLE_TITLE[role]}>{speech.error ? failed(ROLE_TITLE[role], speech.error) : loading}</SettingGroup> : <RoleSection role={role} view={view} write={write} tick={tick} now={now} onChoice={(body) => viewWrite(putChoice(body))}
            extra={role === "listen" ? <LivePreviewRow view={config.view} disabled={!write} /> : role === "speak" && voiceView ?<TextRow label="Language" hint="Empty follows the language managers write to you in." value={voiceView.settings.lang ?? ""}
              placeholder="Same as managers" disabled={!write} onSave={(v) => onSet("lang", v.trim() === "" ? null : v.trim())} /> : undefined} />}
        </Anchor>
      ))}
      <Anchor id="voice-cues"><SoundCues view={config.view} disabled={!write} /></Anchor>
      <Anchor id="voice-bargein"><BargeInSetting view={config.view} disabled={!write} /></Anchor>
      <Anchor id="voice-leave"><LeaveTabSetting view={config.view} disabled={!write} /></Anchor>
      <Anchor id="voice-subtitles"><SubtitlesSetting /></Anchor>
      <Anchor id="voice-companion"><CompanionSetting /></Anchor>
      <Anchor id="voice">
        <SettingGroup title="Spoken updates">
          {voiceView ? <VoiceRows view={voiceView} now={now} disabled={!write} message={message} browser={browser} onSet={onSet} />
            : voice.error ? failed("Spoken updates", voice.error) : loading}
        </SettingGroup>
      </Anchor>
      <ResponseSpeed status={voiceView?.status} />
    </>
  );
}
