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
import { ConnectStep, OldKeys } from "@/components/voice.step.connect.tsx";
import { canTry, TryStep } from "@/components/voice.step.try.tsx";
import { Step } from "@/components/voice.step.tsx";
import { UseStep } from "@/components/voice.step.use.tsx";
import type { ConfigView } from "@/lib/settings.client.ts";
import { resetListenCheck, useSpeech, type SpeechView } from "@/lib/speech.client.ts";
import { cantRun, useFilesWatch } from "@/lib/speech.here.ts";
import { useModels, type ModelsState } from "@/lib/speech.models.client.ts";
import { useTelegram } from "@/lib/telegram.client.ts";
import { abilitiesOf, runChecks, type CheckLine } from "@/lib/voice.abilities.ts";
import { browserVoiceOn, PREF_EVENT, setBrowserVoice, soundBlocked } from "@/lib/voice.browser.ts";
import { putVoiceSetting, summaryLine, useVoice, type VoiceSettings as Settings, type VoiceView } from "@/lib/voice.client.ts";
import { getReplies } from "@/lib/voice.replies.ts";

// Settings › Voice: the status line, then three cards (This computer, Your voice, Try it) and one closed fold with everything else.
// Where nothing runs, only the status line (and old keys still saved). VoicePage owns the data (GET /api/speech and its voices,
// GET /api/voice, one GET /api/voice/replies) and the writes; VoiceBody draws it.

type Message = { tone: "ok" | "bad"; text: string };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const hostRunning = (v: VoiceView | undefined) => !!v && !v.hostDown && v.status !== null && v.status.running !== false;
const canRecord = () => typeof MediaRecorder !== "undefined" && typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;
/** What the owner speaks (ownerLanguage): null = managers follow his messages, undefined = not read yet. */
const ownerOf = (config: ConfigView | undefined): string | null | undefined => {
  const row = config?.settings.find((r) => r.key === "ownerLanguage");
  return !row || row.hidden ? undefined : typeof row.value === "string" ? row.value : null;
};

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

/** Everything that is not one of the three cards, closed. A native <details>, so a link to a row inside opens it. */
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
  /** This computer's speaking voices and the one in use. */ voices: ModelsState; now: number;
  checking: boolean; lines: readonly CheckLine[]; message: Message | null;
  telegram: { on: boolean; setUp?: boolean }; repliesOn: number | null; browser: ReturnType<typeof useBrowserVoice>;
  onTest: () => void; onReload: () => void; onView: (v: SpeechView) => void; /** The settings after a write here. */ onConfig: (c: ConfigView) => void; onVoice: (voice: string) => Promise<void>;
  onSet: <K extends keyof Settings>(key: K, value: Settings[K]) => void;
}

export function VoiceBody({ write, config, Anchor, speech, voice, voices, now, checking, lines, message, telegram, repliesOn, browser, onTest, onReload, onView, onConfig, onVoice, onSet }: VoiceBodyProps) {
  const view = speech.view;
  const v = voice.view;
  const owner = ownerOf(config);
  const status = <Anchor id="voice-status"><StatusLine view={view} lang={owner} spoken={v?.settings.lang ?? owner} error={speech.error} disabled={!write} onRetry={onReload} /></Anchor>;
  if (view && cantRun(view)) {
    return <div className="flex flex-col gap-8">{status}<div className="rounded-lg bg-card empty:hidden"><OldKeys keys={view.oldKeys ?? []} disabled={!write} onReload={onReload} /></div></div>;
  }
  const loading = <p role="status" className="px-4 py-4 text-sm text-muted-foreground">{speech.error ? "Not available until voice loads." : "Loading…"}</p>;
  const abilities = view ? abilitiesOf(view, v, { telegramOn: telegram.on, telegramSetUp: telegram.setUp, repliesOn, canRecord: canRecord(), updatesLine: v ? summaryLine(v, browser.on).text : undefined }) : null;
  return (
    <div className="flex flex-col gap-8">
      {status}
      <Anchor id="speech-providers">
        {view ? <ConnectStep view={view} write={write} onView={onView} onReload={onReload} />
          : <Step title="This computer" hint="Listens and speaks here. Nothing you say or hear leaves it.">{loading}</Step>}
      </Anchor>
      {view && (
        <Anchor id="voice-use">
          <UseStep view={view} write={write} voices={voices} config={config} lang={v ? v.settings.lang : undefined} owner={owner} onVoice={onVoice} onConfig={onConfig} onReload={onReload} onLang={(lang) => onSet("lang", lang)} />
        </Anchor>
      )}
      {view && canTry(view) && <Anchor id="voice-try"><TryStep view={view} write={write} voices={voices.data} /></Anchor>}
      <MoreFold>
        {view && <VoiceChecks view={view} disabled={!write} checking={checking} lines={lines} now={now} onTest={onTest} />}
        <Anchor id="voice-abilities">
          {abilities && view && <AbilityRows abilities={abilities} disabled={!write} updates={v ? { on: v.settings.enabled, onToggle: () => onSet("enabled", !v.settings.enabled) } : null} />}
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
  const voices = useModels("speak", tick);
  const repliesOn = useRepliesOn();
  const browser = useBrowserVoice();
  const [localSpeech, setLocalSpeech] = useState<SpeechView | null>(null);
  const [localConfig, setLocalConfig] = useState<ConfigView | null>(null);
  const [localVoice, setLocalVoice] = useState<Settings | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [checking, setChecking] = useState(false);
  const [lines, setLines] = useState<CheckLine[]>([]);
  // A newer answer of the server replaces what a write or the files watch put here.
  useEffect(() => { setLocalSpeech(null); }, [speech.data]);
  const view = localSpeech ?? speech.data;
  const voiceView = voice.data && { ...voice.data, settings: localVoice ?? voice.data.settings };
  const tgStatus = useTelegram(0).data?.status; // `telegram.enabled` is on by default, even before a bot exists

  const fresh = () => { resetListenCheck(); setLocalSpeech(null); reload(); };
  /** A write whose answer is the new view: shown at once, then the voices are read again. */
  const onView = (v: SpeechView) => { resetListenCheck(); setLocalSpeech(v); reload(); };
  useFilesWatch(view, setLocalSpeech, () => { resetListenCheck(); reload(); });
  const onSet = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    putVoiceSetting(key, value).then((r) => { setLocalVoice(r.settings); setMessage(null); reload(); }, (e: unknown) => setMessage({ tone: "bad", text: errText(e) }));
  };
  const onTest = () => {
    if (!view) return;
    setChecking(true); setLines([]);
    runChecks(view, hostRunning(voiceView), undefined, setLines, ownerOf(localConfig ?? config.view)).finally(() => { setChecking(false); fresh(); });
  };
  const onVoice = async (id: string) => { setLocalVoice((await putVoiceSetting("voice", id)).settings); reload(); };

  return (
    <VoiceBody write={write} config={localConfig ?? config.view} Anchor={Anchor} speech={{ view, error: speech.error }} voice={{ view: voiceView, error: voice.error }} voices={voices} now={Date.now()}
      checking={checking} lines={lines} message={message} repliesOn={repliesOn} browser={browser}
      telegram={{ on: config.view?.settings.find((r) => r.key === "telegram.enabled")?.value === true, setUp: tgStatus ? tgStatus.tokenState === "ok" && !!tgStatus.owner : undefined }}
      onTest={onTest} onReload={fresh} onView={onView} onConfig={setLocalConfig} onVoice={onVoice} onSet={onSet} />
  );
}
