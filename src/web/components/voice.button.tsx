import { useContext, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { NoteSlotContext } from "@/components/note.slot.tsx";
import { AudioLines, ChevronDown, Ear, PhoneOff, Volume2, VolumeX, X } from "lucide-react";
import { KeyHint } from "@/components/ui/key.hint.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { ComposerEntry } from "@/components/workspace.composer.menu.tsx";
import { CHIP, CONV_BUTTON_SAY, liveLabel, pauseLabel, RESUME_CHIP, ResumeButton, useConversation, VOICE_BTN, VOICE_NOTE } from "@/components/conversation.button.tsx";
import { TalkButton, useTalk, type Talk, type TalkProps } from "@/components/mic.button.tsx";
import { WAKE_SAY, wakeChip, wakeQuiet } from "@/components/wake.pill.tsx";
import { cn } from "@/lib/cn.ts";
import { usePlainMicBusy } from "@/lib/conversation.lock.ts";
import type { ConvDeps } from "@/lib/conversation.loop.ts";
import { CONV_SAY, convNote } from "@/lib/conversation.vad.ts";
import { MIC_SAY, micNote, needsKey, SPEECH_SETTINGS_HREF } from "@/lib/mic.record.ts";
import { words } from "../../lang/lang.ts";
import { ariaKeys, useKeyLabel, type ActionId } from "@/lib/shortcuts.keys.ts";
import { onSpeechChange, speechReady } from "@/lib/speech.client.ts";
import { REPLIES_SAY, useVoiceReplies, VOICE_KEY_HREF } from "@/lib/voice.replies.ts";
import { dropHeld } from "@/lib/voice.browser.ts";
import { dismissWakeNote, toggleWake, useHearer, useWake, type Wake } from "@/lib/wake.app.ts";
import { useEarMuted, useEarTurned } from "@/lib/wake.reads.ts";
import { useUnheard } from "@/lib/voice.unheard.ts";
import { turnOff as silence } from "@/components/speech.buttons.tsx";
import { SpeechChip } from "@/components/speech.chip.tsx";
import { getSpeech } from "@/lib/voice.stop.ts";

/** Notes that only say voice was never set up: one calm line takes their place. */
const NOT_SET_UP: ReadonlySet<string> = new Set([CONV_SAY.noKeys, CONV_SAY.noListenKey, CONV_SAY.noSpeakKey, MIC_SAY.noKey]);
const LINK = "underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center";
// Never cut: it takes its own width, and on a phone a long one takes a second line.
const STATE_CHIP = `${CHIP} max-sm:whitespace-normal`;

const SAY = words(
  {
    openVoice: "Open Settings › Voice", dismiss: "Dismiss", voice: "Voice", endConv: "End conversation", conv: "Conversation", talk: "talk back and forth",
    replies: "Voice replies", off: "off", aloud: "on, answers are read aloud", onceSetUp: "on, once voice is set up", repliesOn: "Voice replies are on",
    byEar: "on together with the ear, answers are read aloud", earStays: "off, the ear still listens",
    more: "More ways to use your voice", moreAnd: (state: string) => `More ways to use your voice. ${state}`,
    endTip: "End the conversation", talkTip: "Talk: it writes what you say in the box", end: "End", paused: "Paused",
    pause: "Pause", forManager: "Send what I say to the manager",
  },
  {
    openVoice: "Buka Settings › Voice", dismiss: "Tutup", voice: "Suara", endConv: "Akhiri percakapan", conv: "Percakapan", talk: "bicara dua arah",
    replies: "Balasan suara", off: "mati", aloud: "aktif, jawaban dibacakan", onceSetUp: "aktif, setelah suara disiapkan", repliesOn: "Balasan suara aktif",
    byEar: "aktif bersama telinga, jawaban dibacakan", earStays: "mati, telinga tetap mendengarkan",
    more: "Cara lain memakai suara", moreAnd: (state) => `Cara lain memakai suara. ${state}`,
    endTip: "Akhiri percakapan", talkTip: "Bicara: ucapan Anda ditulis di kotak pesan", end: "Akhiri", paused: "Dijeda",
    pause: "Jeda", forManager: "Kirim ucapan ini ke manager",
  },
);

const SetUp = ({ href }: { href: string }) => <>{REPLIES_SAY().setupText} <a href={href} className={LINK}>{REPLIES_SAY().setupLink}</a></>;

/** What voice has to say, above the message box, until it is closed. */
export function VoiceNote({ text, href, link, onDismiss }: { text: string; href: string | null; /** The words of the link; else the way to Settings. */ link?: string; onDismiss: () => void }) {
  const t = SAY();
  const slot = useContext(NoteSlotContext);
  const note = (
    <span role="status" data-above-box={slot ? undefined : ""} className={slot ? "mb-2 flex items-start gap-2 rounded-md border bg-card p-2 text-xs" : VOICE_NOTE}>
      <span className="min-w-0 flex-1 break-words">{(NOT_SET_UP.has(text) || text === REPLIES_SAY().setupText) && href ? <SetUp href={href} /> : <>{convNote(micNote(text))}{href && <> <a href={href} className={LINK}>{link ?? t.openVoice}</a></>}</>}</span>
      <button type="button" aria-label={t.dismiss} onClick={onDismiss} className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm hover:bg-accent max-sm:size-11"><X aria-hidden className="size-3" /></button>
    </span>
  );
  return slot ? createPortal(note, slot) : note;
}

interface MenuProps {
  /** Left out where no conversation can be held. `busy`: the mic is in use, so none can start. */
  conversation?: { busy: boolean; start: () => void };
  replies: Pick<ReturnType<typeof useVoiceReplies>, "view" | "turnOn" | "turnOff"> & Partial<Pick<ReturnType<typeof useVoiceReplies>, "loading">>;
  /** Where voice is set up; only while it is not. */
  setUp?: string;
  /** "Hai manager"; left out where no conversation can be held. Only its switch-on is offered here: on, the ear is in the row. */
  wake?: Ears & { busy?: boolean };
}

/** The call's switch, as the buttons draw it. */
export type Ears = Pick<Wake, "on" | "state"> & { /** Another manager than this chat's hears him: its name. */ who?: string | null; /** It switched this chat's speaker on. */ turned?: boolean; /** He switched the speaker off: nothing is read. */ muted?: boolean; toggle: () => void };

/**
 * What a phone draws beside the mic: a button where it can, the arrow only for two things at once (conversation, and replies
 * not read aloud yet). While dictating the recording button has the room, so whatever there is waits under the arrow.
 * The ear stands in the row when it is on, or when there is no arrow to hold its entry.
 */
export function phoneVoice(view: MenuProps["replies"]["view"], canConverse: boolean, dictating: boolean, listening = false) {
  const arrow = dictating ? canConverse || !!view : canConverse && !!view && !(view.on && view.ready);
  return { speaker: !!view && !dictating && !arrow, wave: canConverse && !dictating && !arrow, ear: canConverse && !dictating && (listening || !arrow), arrow };
}

/** The arrow's entries, on a phone. A host that does not know voice replies has no entry for them. */
export function VoiceMenu({ conversation: c, replies: { view, turnOn, turnOff }, setUp, wake }: MenuProps) {
  const t = SAY();
  return (
    <div role="menu" aria-label={t.voice} className="w-80 max-w-full py-1">
      {c && <ComposerEntry icon={AudioLines} name={t.conv} state={t.talk} disabled={c.busy} onSelect={c.start} />}
      {c && <p className="px-3 pb-2 text-xs text-muted-foreground">{CONV_BUTTON_SAY().does}</p>}
      {wake && !wake.on && <ComposerEntry icon={Ear} name={WAKE_SAY().name} state={t.off} disabled={wake.busy} onSelect={wake.toggle} />}
      {wake && !wake.on && <p className="px-3 pb-2 text-xs text-muted-foreground">{WAKE_SAY().offQuiet}</p>}
      {view && <ComposerEntry icon={Volume2} name={t.replies} state={!view.on ? t.off : view.ready ? t.aloud : t.onceSetUp} mark={view.on && view.ready ? "info" : undefined} onSelect={view.on ? turnOff : turnOn} />}
      {setUp && <p className="border-t px-3 py-2 text-xs text-muted-foreground"><SetUp href={setUp} /></p>}
    </div>
  );
}

/** A tooltip's sentence with the key that does it. */
const Tip = ({ text, id }: { text: string; id: ActionId }) => <span className="flex items-center gap-2">{text}<KeyHint id={id} /></span>;

/** A quiet row under a tooltip's sentence: what another key does now. Without a key there is no row. */
function KeyRow({ text, id }: { text: string; id: ActionId }) {
  return useKeyLabel(id) ? <span className="flex items-center justify-between gap-4 text-muted-foreground [@media(pointer:coarse)]:hidden">{text}<KeyHint id={id} /></span> : null;
}

/** What a click on the voice replies button does, and its key: on (true), off (false), or open the voice settings (null). */
const pressReplies = ({ view, turnOn, turnOff }: MenuProps["replies"]): boolean | null => {
  if (!view?.on) { turnOn(); return true; }
  if (view.ready) { turnOff(); return false; }
  location.hash = VOICE_KEY_HREF;
  return null;
};

/** A button that waits for dictation to end: it keeps its place, so the mic does not move under the pointer. */
const WAITING = "disabled:opacity-50 disabled:hover:bg-transparent disabled:hover:text-muted-foreground";

/** A switch that is on. */
const LIT = "bg-tone-info-bg text-tone-info-fg hover:bg-tone-info-bg hover:text-tone-info-fg";

/** The ear: on, it listens for "hai manager"; pressed but quiet while it cannot. It pulses softly while it waits for the sentence. `silent`: the speaker beside it is off. */
function EarButton({ wake: { on, state, toggle }, silent, dictating, phone }: { wake: Ears; silent: boolean; dictating: boolean; phone: boolean }) {
  const t = WAKE_SAY();
  const quiet = on ? wakeQuiet(state) : null;
  const lit = on && !dictating;
  return (
    <Tooltip side="top" content={on ? <Tip text={quiet ? t[quiet] : silent ? t.mutedTip : t.onTip} id="wake" /> : <span className="flex flex-col gap-1"><Tip text={t.offTip} id="wake" /><span className="text-muted-foreground">{t.offQuiet}</span></span>}>
      <button type="button" data-focus-skip="" aria-label={t.name} aria-keyshortcuts={ariaKeys("wake")} aria-pressed={on} disabled={dictating} onClick={toggle}
        className={cn(VOICE_BTN, WAITING, !phone && "max-sm:hidden", lit && LIT, lit && quiet && "opacity-50", lit && state === "called" && "motion-safe:animate-pulse")}>
        <Ear aria-hidden className="size-4" />
      </button>
    </Tooltip>
  );
}

/**
 * Conversation, the call's ear and voice replies as their own buttons beside the microphone; `phoneVoice` says which of them a phone shows.
 * Replies switched on before voice works look off, and a click opens the voice settings.
 */
export function VoiceToggles({ conversation: c, replies, wake, dictating = false }: Pick<MenuProps, "conversation" | "replies"> & { wake?: Ears; dictating?: boolean }) {
  const t = SAY();
  const { view } = replies;
  useKeyLabel("conversation"); // drawn again when a key changes, for `aria-keyshortcuts`
  useKeyLabel("replies");
  useKeyLabel("wake");
  const phone = phoneVoice(view, !!c, dictating, wake?.on);
  const state = view && `${t.replies}: ${!view.on ? t.off : view.ready ? t.aloud : t.onceSetUp}`;
  const heard = !!view?.on && view.ready;
  // To the eye the two buttons explain each other; the name read out stays the plain state.
  const tip = heard && wake?.on && wake.turned ? `${t.replies}: ${t.byEar}` : view && !view.on && wake?.on ? `${t.replies}: ${t.earStays}` : state;
  const Speaker = heard ? Volume2 : VolumeX;
  return (
    <>
      {c && (
        <Tooltip side="top" content={<span className="flex flex-col gap-1"><Tip text={CONV_BUTTON_SAY().start} id="conversation" /><span className="text-muted-foreground">{CONV_BUTTON_SAY().tip}</span></span>}>
          <button type="button" data-focus-skip="" aria-label={t.conv} aria-keyshortcuts={ariaKeys("conversation")} disabled={c.busy || dictating} onClick={c.start} className={cn(VOICE_BTN, WAITING, !phone.wave && "max-sm:hidden")}><AudioLines aria-hidden className="size-4" /></button>
        </Tooltip>
      )}
      {wake && <EarButton wake={wake} silent={!!wake.muted && !heard} dictating={dictating} phone={phone.ear} />}
      {view && state && tip && (
        <Tooltip side="top" content={<Tip text={tip} id="replies" />}>
          <button type="button" data-focus-skip="" aria-label={state} aria-keyshortcuts={ariaKeys("replies")} aria-pressed={heard} aria-busy={replies.loading || undefined} disabled={dictating} onClick={() => pressReplies(replies)}
            className={cn(VOICE_BTN, WAITING, !phone.speaker && "max-sm:hidden", heard && !dictating && LIT)}>
            <Speaker aria-hidden className="size-4" />
          </button>
        </Tooltip>
      )}
    </>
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

/** The message box's voice buttons: the mic dictates, conversation and voice replies sit beside it. While a conversation runs, the button that ends it stands there alone. */
export function VoiceButton({ managerId, canConverse, canSwitch, working, send, onText, onLive }: Props) {
  const replies = useVoiceReplies(canSwitch ? managerId : undefined);
  const { view } = replies;
  // While this manager speaks, its speaker button also silences it, and says so with Undo.
  const switches = { ...replies, turnOff: () => {
    dropHeld();
    const said = getSpeech();
    if (managerId && said.state !== "idle" && said.managerId === managerId) silence(managerId);
    else replies.turnOff();
  } };
  const talk = useTalk({ onText, onLive }, false, { managerId: canConverse ? managerId : undefined, replies: view ? () => pressReplies(switches) : undefined });
  const conv = useConversation({ managerId: canConverse ? managerId : undefined, send, working, onLive });
  const micBusy = usePlainMicBusy(); // the plain mic records: one recording at a time
  const wake = useWake();
  const hearer = useHearer();
  const turned = useEarTurned(managerId);
  const muted = useEarMuted();
  const ears = canConverse && managerId ? { on: wake.on, state: wake.state, turned, muted, who: wake.to && wake.to !== managerId ? hearer : null, toggle: toggleWake } : undefined;
  const [noKey, setNoKey] = useState(false);
  // Known before the menu opens, so the menu does not grow under the pointer.
  const check = () => void speechReady().then((r) => setNoKey(!r.listen));
  useEffect(() => {
    if (!canConverse) return;
    check();
    return onSpeechChange(check);
  }, [canConverse]);
  const { mic } = talk;
  const unheard = useUnheard();
  // One note at a time: what he just did comes first.
  const note = mic.message ? { text: mic.code === "no-key" ? MIC_SAY.noKey : mic.message, href: needsKey(mic.message, mic.code) ? SPEECH_SETTINGS_HREF : null, onDismiss: mic.dismiss }
    : conv.note ? { text: conv.note, href: conv.noteHref, onDismiss: conv.dismiss }
    : replies.failed ? { text: REPLIES_SAY().failed, href: null, onDismiss: replies.dismiss }
    : replies.unready ? { text:REPLIES_SAY().setupText, href: VOICE_KEY_HREF, onDismiss: replies.dismiss }
    : view?.idle && !view.on ? { text: REPLIES_SAY().idle, href: null, onDismiss: replies.dismiss }
    : ears && wake.note ? { ...wake.note, onDismiss: dismissWakeNote } : view?.on ? unheard : null;
  return <VoiceControls managerId={managerId} talk={talk} conv={conv} replies={switches} wake={ears} managed={!!managerId} canConverse={canConverse} micBusy={micBusy} onMenu={check} note={note}
    setUp={noKey ? SPEECH_SETTINGS_HREF : view?.on && !view.ready ? VOICE_KEY_HREF : undefined} />;
}

interface ControlsProps {
  talk: Talk;
  conv: Pick<ReturnType<typeof useConversation>, "state" | "hearing" | "pause" | "resumable" | "sendNow" | "resume" | "start" | "stop">;
  replies: MenuProps["replies"];
  wake?: Ears;
  /** The chat has a manager. */
  managed: boolean;
  /** Which one, for the speaking controls. */
  managerId?: string;
  canConverse: boolean;
  micBusy: boolean;
  setUp?: string;
  onMenu: () => void;
  note: Parameters<typeof VoiceNote>[0] | null;
}

/** What `VoiceButton` draws, from plain values: a lit control names what runs or is switched on, so the ear and the speaker may both be. */
export function VoiceControls({ talk, conv, replies, wake, managed, managerId, canConverse, micBusy, setUp, onMenu, note }: ControlsProps) {
  const t = SAY();
  useKeyLabel("conversation"); // drawn again when a key changes, for the `aria-keyshortcuts` of Resume and End
  useKeyLabel("endConversation");
  const on = conv.state !== "off";
  const dictating = talk.mic.state !== "idle";
  const { view } = replies;
  const speaks = view?.on ? (view.ready ? t.repliesOn : REPLIES_SAY().setupText) : null;
  const more = speaks ? t.moreAnd(speaks) : t.more;
  const paused = conv.state === "paused";
  const conversation = canConverse ? { busy: micBusy, start: conv.start } : undefined;
  const ears = canConverse && managed ? wake : undefined;
  const called = !on && ears?.on ? wakeChip(ears.state, ears.who) : null;
  return (
    // With the call's words beside four buttons a narrow box has no room for one line, so they go above.
    <span className={cn("inline-flex min-w-0 items-center justify-end gap-1 max-sm:flex-wrap has-data-speech:flex-wrap", called && "flex-wrap")}>
      <SpeechChip managerId={managerId} />
      {called && <span role="status" aria-live="polite" className={cn(STATE_CHIP, "bg-tone-info/10 whitespace-normal text-foreground")}>{called}</span>}
      {/* The state sits in its own slot beside the button, in the row's flow, so it never covers other composer text. A pause counting
          down turns it into a button that sends at once. */}
      {on && (conv.pause !== null
        ? <button type="button" title={CONV_BUTTON_SAY().sendNow} onClick={conv.sendNow} className={`${STATE_CHIP} hover:bg-accent hover:text-accent-foreground max-sm:min-h-11`}><span role="status" aria-live="polite">{pauseLabel(conv.pause)}</span><span className="sr-only">. {CONV_BUTTON_SAY().sendNow}</span></button>
        // Paused: what to say is in the title (and Resume's), so the chip is never cut in the middle of the phrase.
        // A phone only reads it out: Resume says it there, and the buttons stay on one line.
        : <span role="status" aria-live="polite" title={paused ? liveLabel("paused", false) : undefined} className={cn(STATE_CHIP, paused && "max-sm:sr-only")}>{paused ? t.paused : liveLabel(conv.state, conv.hearing)}</span>)}
      {conv.resumable && (
        <button type="button" title={CONV_BUTTON_SAY().resumeTip} disabled={micBusy} onClick={conv.start} className={RESUME_CHIP}>{CONV_BUTTON_SAY().resume}</button>
      )}
      {/* Resume and End wrap as one: a narrow phone never puts Resume above End. */}
      <span className={cn("inline-flex items-center", paused && "gap-1")}>
        {paused && <Tooltip side="top" content={<Tip text={CONV_BUTTON_SAY().listenTip} id="conversation" />}><ResumeButton onResume={conv.resume} /></Tooltip>}
        {on ? (
          // Paused, the conversation's key goes on, and Resume tells it.
          <Tooltip side="top" content={<span className="flex flex-col gap-1"><span className="flex items-center justify-between gap-4">{t.endTip}<KeyHint id="endConversation" or="Esc" /></span>{!paused && <KeyRow text={t.pause} id="conversation" />}<KeyRow text={t.forManager} id="dictate" /></span>}>
            <button type="button" data-focus-skip="" aria-label={t.endConv} aria-keyshortcuts={ariaKeys("endConversation")} aria-pressed="true" onClick={conv.stop} className={cn(VOICE_BTN, "gap-1 px-2 text-xs font-medium", !paused && "bg-tone-info-bg text-tone-info-fg")}>
              <PhoneOff aria-hidden className="size-4" />{t.end}
            </button>
          </Tooltip>
        ) : <TalkButton talk={talk} tip={t.talkTip} />}
        {/* A running conversation takes their place, menu included: answers are always spoken in it. */}
        {!on && managed && <VoiceToggles conversation={conversation} replies={replies} wake={ears} dictating={dictating} />}
        {!on && managed && phoneVoice(view, canConverse, dictating).arrow && (
          <Popover align="end" label={t.voice} trigger={(p) => (
            <Tooltip side="top" content={more} suppressed={p["aria-expanded"]}>
              <button type="button" aria-haspopup="menu" aria-label={more} {...p} onClick={onMenu}
                className={cn(VOICE_BTN, "min-w-6 aria-expanded:bg-accent sm:hidden")}>
                <ChevronDown aria-hidden className="size-3" />
              </button>
            </Tooltip>
          )}>
            <VoiceMenu conversation={conversation} replies={replies} setUp={setUp} wake={ears && { ...ears, busy: dictating }} />
          </Popover>
        )}
      </span>
      {note && <VoiceNote {...note} />}
    </span>
  );
}
