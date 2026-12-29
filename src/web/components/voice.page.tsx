import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { ChevronDown, Speech } from "lucide-react";
import { SettingGroup } from "@/components/settings.generic.tsx";
import { BargeInSetting } from "@/components/barge.in.setting.tsx";
import { LeaveTabSetting } from "@/components/leave.tab.setting.tsx";
import { AbilityRows } from "@/components/voice.abilities.tsx";
import { SoundCues } from "@/components/voice.cues.tsx";
import { SubtitlesSetting } from "@/components/subtitle.setting.tsx";
import { CompanionSetting } from "@/components/companion.setting.tsx";
import { VoiceRows } from "@/components/voice.settings.tsx";
import { ResponseSpeed } from "@/components/voice.speed.tsx";
import { StatusLine, VoiceChecks } from "@/components/voice.status.tsx";
import { ConnectStep } from "@/components/voice.step.connect.tsx";
import { TryStep } from "@/components/voice.step.try.tsx";
import { Step } from "@/components/voice.step.tsx";
import { UseStep } from "@/components/voice.step.use.tsx";
import type { ConfigView } from "@/lib/settings.client.ts";
import { resetListenCheck, speechError, useSpeech, type SpeechView } from "@/lib/speech.client.ts";
import { HERE, useFilesWatch } from "@/lib/speech.here.ts";
import { putChoice, type ChoiceBody } from "@/lib/speech.models.client.ts";
import { useTelegram } from "@/lib/telegram.client.ts";
import { abilitiesOf, checkSpeech, claimAutoCheck, keyFixes, runChecks, type CheckLine } from "@/lib/voice.abilities.ts";
import { browserVoiceOn, PREF_EVENT, setBrowserVoice, soundBlocked } from "@/lib/voice.browser.ts";
import { putVoiceSetting, summaryLine, useVoice, type VoiceSettings as Settings, type VoiceView } from "@/lib/voice.client.ts";
import { getReplies } from "@/lib/voice.replies.ts";

// Settings › Voice: the status line, then three steps (1 Who listens and speaks, 2 Try, 3 Use) and one closed fold with everything else.
// VoicePage owns the data (GET /api/speech, GET /api/voice, one GET /api/voice/replies; the steps read their models) and the
// writes; VoiceBody draws it.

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

/** Everything that is not one of the three steps, closed. A native <details>, so a link to a row inside opens it. */
function MoreFold({ children }: { children: ReactNode }) {
  return (
    <details className="group/more">
      <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 rounded-lg border bg-card px-4 py-2.5 transition-colors hover:bg-muted/50 focus-ring [&::-webkit-details-marker]:hidden">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-sm font-medium text-foreground">More voice settings</span>
          <span className="text-sm text-muted-foreground">Checks, sounds, interrupting, subtitles, companion and spoken updates.</span>
        </span>
        <ChevronDown aria-hidden className="size-4 shrink-0 text-muted-foreground motion-safe:transition-transform group-open/more:rotate-180" />
      </summary>
      <div className="flex flex-col gap-6 pt-6">{children}</div>
    </details>
  );
}

export interface VoiceBodyProps {
  write: boolean; config: ConfigView | undefined;
  /** Wraps a section in its `?focus=` anchor (settings.sections.tsx `Whole`). */ Anchor: ComponentType<{ id: string; children: ReactNode }>;
  speech: { view: SpeechView | undefined; error: Error | undefined }; voice: { view: VoiceView | undefined; error: Error | undefined };
  /** Bumped when the views were read again: the steps then read their models again. */ tick: number; now: number;
  checking: boolean; lines: readonly CheckLine[]; message: Message | null;
  telegram: { on: boolean; setUp?: boolean }; repliesOn: number | null; browser: ReturnType<typeof useBrowserVoice>;
  onTest: () => void; onReload: () => void; onView: (v: SpeechView) => void; /** The settings after a write here. */ onConfig: (c: ConfigView) => void; onChoice: (body: ChoiceBody) => Promise<void>;
  onSet: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
}

export function VoiceBody({ write, config, Anchor, speech, voice, tick, now, checking, lines, message, telegram, repliesOn, browser, onTest, onReload, onView, onConfig, onChoice, onSet }: VoiceBodyProps) {
  const view = speech.view;
  const v = voice.view;
  const loading = <p role="status" className="px-4 py-4 text-sm text-muted-foreground">{speech.error ? "Not available until voice loads." : "Loading…"}</p>;
  const abilities = view ? abilitiesOf(view, v, { telegramOn: telegram.on, telegramSetUp: telegram.setUp, repliesOn, canRecord: canRecord(), updatesLine: v ? summaryLine(v, browser.on).text : undefined }) : null;
  return (
    <div className="flex flex-col gap-8">
      <Anchor id="voice-status"><StatusLine view={view} error={speech.error} disabled={!write} onRetry={onReload} /></Anchor>
      <Anchor id="speech-providers">
        {view ? <ConnectStep view={view} write={write} checking={checking} now={now} onView={onView} onConfig={onConfig} onReload={onReload} />
          : <Step n={1} title="Who listens and speaks" hint="What turns your voice into text and reads answers aloud.">{loading}</Step>}
      </Anchor>
      <Anchor id="voice-try">
        {view ? <TryStep view={view} write={write} tick={tick} onChoice={onChoice} /> : <Step n={2} title="Try it" hint="Hear and compare models before you choose.">{loading}</Step>}
      </Anchor>
      <Anchor id="voice-use">
        {view ? <UseStep view={view} write={write} tick={tick} now={now} config={config} lang={v ? v.settings.lang : undefined} onChoice={onChoice} onView={onView} onConfig={onConfig} onReload={onReload} onLang={(lang) => onSet("lang", lang)} />
          : <Step n={3} title="Use it" hint="What your conversations run on.">{loading}</Step>}
      </Anchor>
      <MoreFold>
        {view && <VoiceChecks view={view} disabled={!write} checking={checking} lines={lines} now={now} onTest={onTest} />}
        <Anchor id="voice-abilities">
          {abilities && view && <AbilityRows abilities={abilities} disabled={!write} shared={keyFixes(view)} updates={v ? { on: v.settings.enabled, onToggle: () => onSet("enabled", !v.settings.enabled) } : null} />}
        </Anchor>
        <Anchor id="voice-cues"><SoundCues view={config} disabled={!write} /></Anchor>
        <Anchor id="voice-bargein"><BargeInSetting view={config} disabled={!write} /></Anchor>
        <Anchor id="voice-leave"><LeaveTabSetting view={config} disabled={!write} /></Anchor>
        <Anchor id="voice-subtitles"><SubtitlesSetting /></Anchor>
        <Anchor id="voice-companion"><CompanionSetting /></Anchor>
        <Anchor id="voice">
          <SettingGroup title="Spoken updates" icon={Speech}>
            {v ? <VoiceRows view={v} now={now} disabled={!write} message={message} browser={browser} onSet={onSet} />
              : voice.error ? <p role="alert" className="px-4 py-3 text-sm text-tone-danger-fg">Couldn't load Spoken updates. {voice.error.message}</p> : loading}
          </SettingGroup>
        </Anchor>
        <ResponseSpeed status={v?.status} />
      </MoreFold>
    </div>
  );
}

export function VoicePage({ write, config, Anchor }: { write: boolean; config: { view: ConfigView | undefined }; Anchor: VoiceBodyProps["Anchor"] }) {
  const [tick, setTick] = useState(0);
  const reload = () => setTick((t) => t + 1);
  const speech = useSpeech(tick);
  const voice = useVoice(tick);
  const repliesOn = useRepliesOn();
  const browser = useBrowserVoice();
  const [localSpeech, setLocalSpeech] = useState<SpeechView | null>(null);
  const [localConfig, setLocalConfig] = useState<ConfigView | null>(null);
  const [localVoice, setLocalVoice] = useState<Settings | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [checking, setChecking] = useState(false);
  const [lines, setLines] = useState<CheckLine[]>([]);
  const view = localSpeech ?? speech.data;
  const voiceView = voice.data && { ...voice.data, settings: localVoice ?? voice.data.settings };
  const tgStatus = useTelegram(0).data?.status; // `telegram.enabled` is on by default, even before a bot exists

  const fresh = () => { resetListenCheck(); setLocalSpeech(null); reload(); };
  /** A write whose answer is the new view: shown at once, then the models are read again (who is used, In use). */
  const onView = (v: SpeechView) => { resetListenCheck(); setLocalSpeech(v); reload(); };
  useFilesWatch(view, setLocalSpeech, () => { resetListenCheck(); reload(); });
  const onSet = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    putVoiceSetting(key, value).then((r) => { setLocalVoice(r.settings); setMessage(null); reload(); }, (e: unknown) => setMessage({ tone: "bad", text: errText(e) }));
  };
  const onTest = () => {
    if (!view) return;
    setChecking(true); setLines([]);
    runChecks(view, hostRunning(voiceView), undefined, setLines).finally(() => { setChecking(false); fresh(); });
  };

  const keyed = !!view?.providers.some((p) => p.keySaved && p.id !== HERE); // the check asks services only
  useEffect(() => { // the silent check on opening: badges go Checking… → Working with no click
    if (!write || !keyed || !claimAutoCheck(session(), Date.now())) return;
    setChecking(true);
    checkSpeech().then(
      () => fresh(),
      (e: unknown) => console.warn(`voice page: the check on opening failed: ${speechError(e)}`),
    ).finally(() => setChecking(false));
  }, [write, keyed]); // eslint-disable-line react-hooks/exhaustive-deps -- once the keys are known

  return (
    <VoiceBody write={write} config={localConfig ?? config.view} Anchor={Anchor} speech={{ view, error: speech.error }} voice={{ view: voiceView, error: voice.error }} tick={tick} now={Date.now()}
      checking={checking} lines={lines} message={message} repliesOn={repliesOn} browser={browser}
      telegram={{ on: config.view?.settings.find((r) => r.key === "telegram.enabled")?.value === true, setUp: tgStatus ? tgStatus.tokenState === "ok" && !!tgStatus.owner : undefined }}
      onTest={onTest} onReload={fresh} onView={onView} onConfig={setLocalConfig} onChoice={(body) => putChoice(body).then(onView)} onSet={onSet} />
  );
}
