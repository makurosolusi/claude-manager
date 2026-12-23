import { useEffect, useState } from "react";
import { AudioLines, ChevronDown, Volume2, X } from "lucide-react";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { LiveDot } from "@/components/live.dot.tsx";
import { ComposerEntry } from "@/components/workspace.composer.menu.tsx";
import { CONVERSATION_TIP, liveLabel, pauseLabel, RESUME_LABEL, RESUME_TIP, ResumeButton, SEND_NOW, useConversation, VOICE_BTN, VOICE_NOTE } from "@/components/conversation.button.tsx";
import { TalkButton, useTalk, type TalkProps } from "@/components/mic.button.tsx";
import { cn } from "@/lib/cn.ts";
import { usePlainMicBusy } from "@/lib/conversation.lock.ts";
import type { ConvDeps } from "@/lib/conversation.loop.ts";
import { CONV_SAY, convNote } from "@/lib/conversation.vad.ts";
import { MIC_SAY, needsKey, SPEECH_SETTINGS_HREF } from "@/lib/mic.record.ts";
import { SELECTED } from "@/lib/selected.style.ts";
import { onSpeechChange, speechReady } from "@/lib/speech.client.ts";
import { IDLE_OFF_TEXT, useVoiceReplies, VOICE_KEY_HREF, VOICE_SETUP } from "@/lib/voice.replies.ts";

/** Notes that only say voice was never set up: one calm line takes their place. */
const NOT_SET_UP: ReadonlySet<string> = new Set([CONV_SAY.noKeys, CONV_SAY.noListenKey, CONV_SAY.noSpeakKey, MIC_SAY.noKey]);
const LINK = "underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center";
const CHIP = "max-w-44 truncate rounded-full max-sm:max-w-24 border px-2 py-0.5 text-xs whitespace-nowrap text-muted-foreground";

const SetUp = ({ href }: { href: string }) => <>{VOICE_SETUP.text} <a href={href} className={LINK}>{VOICE_SETUP.link}</a></>;

/** What voice has to say, over the message box, until it is closed. */
export function VoiceNote({ text, href, onDismiss }: { text: string; href: string | null; onDismiss: () => void }) {
  return (
    <span role="status" className={VOICE_NOTE}>
      <span className="flex-1">{NOT_SET_UP.has(text) && href ? <SetUp href={href} /> : <>{convNote(text)}{href && <> <a href={href} className={LINK}>Open Settings › Voice</a></>}</>}</span>
      <button type="button" aria-label="Dismiss" onClick={onDismiss} className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm hover:bg-accent max-sm:size-11"><X aria-hidden className="size-3" /></button>
    </span>
  );
}

interface MenuProps {
  /** Left out where no conversation can be held. `busy`: the mic is in use, so none can start. */
  conversation?: { on: boolean; busy: boolean; start: () => void; stop: () => void };
  replies: Pick<ReturnType<typeof useVoiceReplies>, "view" | "turnOn" | "turnOff">;
  /** Where voice is set up; only while it is not. */
  setUp?: string;
}

/** What the voice button does besides dictating. A host that does not know voice replies has no entry for them. */
export function VoiceMenu({ conversation: c, replies: { view, turnOn, turnOff }, setUp }: MenuProps) {
  return (
    <div role="menu" aria-label="Voice" className="w-80 max-w-full py-1">
      {c && <ComposerEntry icon={AudioLines} name={c.on ? "End conversation" : "Conversation"} state={c.on ? "on" : "talk back and forth"} disabled={c.busy && !c.on} onSelect={c.on ? c.stop : c.start} />}
      {c && !c.on && <p className="px-3 pb-2 text-xs text-muted-foreground">{CONVERSATION_TIP}</p>}
      {view && <ComposerEntry icon={Volume2} name="Voice replies" state={!view.on ? "off" : view.ready ? "on, answers are read aloud" : "on, once voice is set up"} mark={view.on && view.ready ? "info" : undefined} onSelect={view.on ? turnOff : turnOn} />}
      {setUp && <p className="border-t px-3 py-2 text-xs text-muted-foreground"><SetUp href={setUp} /></p>}
    </div>
  );
}

interface Props extends TalkProps {
  /** The chat's manager; without one the button only dictates. */
  managerId: string | undefined;
  /** A conversation can be held here now (the chat takes messages). */
  canConverse: boolean;
  /** Voice replies can be switched here (the dashboard is not read-only). */
  canSwitch: boolean;
  working: boolean;
  send: ConvDeps["send"];
}

/** The message box's one voice button: a click dictates; conversation and voice replies are in its menu. While a conversation runs the button shows it and ends it. */
export function VoiceButton({ managerId, canConverse, canSwitch, working, send, onText, onLive }: Props) {
  const talk = useTalk({ onText, onLive });
  const conv = useConversation({ managerId: canConverse ? managerId : undefined, send, working, onLive });
  const replies = useVoiceReplies(canSwitch ? managerId : undefined);
  const micBusy = usePlainMicBusy(); // the plain mic records: one recording at a time
  const [noKey, setNoKey] = useState(false);
  // Known before the menu opens, so the menu does not grow under the pointer.
  const check = () => void speechReady().then((r) => setNoKey(!r.listen));
  useEffect(() => {
    if (!canConverse) return;
    check();
    return onSpeechChange(check);
  }, [canConverse]);
  const { mic } = talk;
  const on = conv.state !== "off";
  const { view } = replies;
  const speaks = view?.on ? (view.ready ? "Voice replies are on" : VOICE_SETUP.text) : null;
  const more = speaks ? `More ways to use your voice. ${speaks}` : "More ways to use your voice";
  // One note at a time: what he just did comes first.
  const note = mic.message ? { text: mic.code === "no-key" ? MIC_SAY.noKey : mic.message, href: needsKey(mic.message, mic.code) ? SPEECH_SETTINGS_HREF : null, onDismiss: mic.dismiss }
    : conv.note ? { text: conv.note, href: conv.noteHref, onDismiss: conv.dismiss }
    : view?.idle && !view.on ? { text: IDLE_OFF_TEXT, href: null, onDismiss: replies.dismiss } : null;
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-1">
      {/* The state sits in its own slot beside the button, in the row's flow, so it never covers other composer text. A pause counting
          down turns it into a button that sends at once. */}
      {on && (conv.pause !== null
        ? <button type="button" title={SEND_NOW} onClick={conv.sendNow} className={`${CHIP} hover:bg-accent hover:text-accent-foreground max-sm:min-h-11`}><span role="status" aria-live="polite">{pauseLabel(conv.pause)}</span><span className="sr-only">. {SEND_NOW}</span></button>
        : <span role="status" aria-live="polite" className={CHIP}>{liveLabel(conv.state, conv.hearing)}</span>)}
      {conv.state === "paused" && <ResumeButton onResume={conv.resume} />}
      {conv.resumable && (
        <button type="button" title={RESUME_TIP} disabled={micBusy} onClick={conv.start}
          className={`${SELECTED} rounded-full border px-2 py-0.5 text-xs whitespace-nowrap hover:opacity-90 max-sm:min-h-11`}>{RESUME_LABEL}</button>
      )}
      <span className="inline-flex items-center">
        {on ? (
          <Tooltip side="top" content="End the conversation (Esc)">
            <button type="button" data-focus-skip="" aria-label="End conversation" title="End conversation" aria-pressed="true" onClick={conv.stop} className={`${VOICE_BTN} bg-tone-info-bg text-tone-info-fg`}>
              <AudioLines aria-hidden className="size-4 animate-pulse motion-reduce:animate-none" />
            </button>
          </Tooltip>
        ) : <TalkButton talk={talk} tip="Talk: it writes what you say in the box" />}
        {managerId && (canConverse || view) && (
          <Popover align="end" label="Voice" trigger={(p) => (
            <Tooltip side="top" content={more} suppressed={p["aria-expanded"]}>
              <button type="button" aria-haspopup="menu" aria-label={more} {...p} onClick={check}
                className={cn(VOICE_BTN, "relative min-w-6 aria-expanded:bg-accent")}>
                <ChevronDown aria-hidden className="size-3" />
                {speaks && <span className="absolute top-1 right-0 inline-flex max-sm:top-2 max-sm:right-2"><LiveDot tone={view?.ready ? "info" : "neutral"} label="" pulse={false} /></span>}
              </button>
            </Tooltip>
          )}>
            <VoiceMenu conversation={canConverse ? { on, busy: micBusy, start: conv.start, stop: conv.stop } : undefined} replies={replies} setUp={noKey ? SPEECH_SETTINGS_HREF : view?.on && !view.ready ? VOICE_KEY_HREF : undefined} />
          </Popover>
        )}
      </span>
      {note && <VoiceNote {...note} />}
    </span>
  );
}
