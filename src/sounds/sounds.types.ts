/**
 * The moments a sound can play for, and what each is stored under in config.json. `request`: a message needs the owner's yes or no.
 * `message`: any other message for a manager. `chat`: a private chat message. `browser_open`: an agent opened a browser (or one with a
 * known starter was detected). `report`: a main session's turn closed with a text for the owner.
 */
export const SOUND_EVENTS = ["confirm", "request", "message", "chat", "report", "turn_end", "all_done", "browser_open"] as const;
export type SoundEvent = (typeof SOUND_EVENTS)[number];
export const SOUND_KEYS = {
  confirm: "soundConfirm", request: "soundRequest", message: "soundMessage", chat: "soundChat", report: "soundReport", turn_end: "soundTurnEnd", all_done: "soundAllDone", browser_open: "soundBrowserOpen",
} as const satisfies Record<SoundEvent, string>;
export type SoundKey = (typeof SOUND_KEYS)[SoundEvent];

export const isSoundEvent = (v: unknown): v is SoundEvent => typeof v === "string" && (SOUND_EVENTS as readonly string[]).includes(v);

export const DEFAULT_SOUND_VOLUME = 0.7;
export const SOUND_VOLUME_RANGE = [0, 1] as const;
/** A custom sound over this size is refused (it is read and played whole). */
export const MAX_SOUND_BYTES = 5 * 1024 * 1024;
/** Extensions a custom sound may have; the system folders may also hold ogg/oga (freedesktop). */
export const CUSTOM_SOUND_EXTS = [".mp3", ".wav", ".aiff", ".aif", ".m4a"] as const;
export const SYSTEM_SOUND_EXTS = [...CUSTOM_SOUND_EXTS, ".oga", ".ogg"] as const;

/** `app:<name>`, `system:<Name>` or `custom:<file name>`: no path separator, no leading dot, so an id can never leave its folder. */
// eslint-disable-next-line no-control-regex -- control characters are exactly what an id must not hold
export const SOUND_ID_RE = /^(?:app|system|custom):(?!\.)[^\\/\u0000-\u001f:*?"<>|]{1,120}$/;

/** The sound an event plays: its own, or for `all_done` with none set the `turn_end` sound, so setting only `turn_end` is heard at every turn end. */
export const soundFor = (events: Record<SoundEvent, string | null>, event: SoundEvent): string | null =>
  events[event] ?? (event === "all_done" ? events.turn_end : null);

/** One sound the owner can pick. */
export interface SoundInfo { id: string; label: string; kind: "app" | "system" | "custom" }
