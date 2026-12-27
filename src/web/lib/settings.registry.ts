import { TIER_ORDER } from "@/lib/model.tier.ts";
import { EVENTS, soundSpot } from "@/lib/sounds.api.ts";
import { SOUND_KEYS } from "../../sounds/sounds.types.ts";
import { words } from "../../lang/lang.ts";
import { ENTRY_TEXT_ID, type EntryText } from "./settings.registry.id.ts";

// Section names are English in both languages; titles and descriptions follow the page's language (the entries' Indonesian: settings.registry.id.ts).
const SAY = words(
  {
    sections: {
      general: "General", notifications: "Notifications", messages: "Messages", voice: "Voice", managers: "Managers", protection: "Protection",
      budget: "Budget", models: "Models", "claude-code": "Claude Code", market: "Market", feedback: "Feedback", system: "System",
    },
    protectionAbout: "What Claude does by itself and what it asks you first.",
    protection: { label: "Protection", help: "Presets, mode, cells, sleep and authority." },
    managerApprovals: { label: "Manager answers helpers", help: "A manager may answer its own helpers' permission prompts, with a reason. Each answer is logged; you can still answer first." },
    managerApprovalGraceMin: { label: "Manager answer window", help: "Minutes a helper's prompt waits for its manager while you sleep before it is denied (1 to 10)." },
    logDetail: { label: "Log detail", help: "What Logs records per action: full, basic (names only) or off (only who, what kind and the outcome)." },
    logValues: { full: "full", basic: "basic", off: "off" },
    nameValues: { people: "People (default)", en: "Animals, English", id: "Animals, Indonesian" },
    about: {
      general: "Appearance, language, privacy and updates.",
      notifications: "How you hear from managers: Telegram, sounds and alerts.",
      messages: "Your managers may talk with people you connected about projects you share; work, files, commands, secrets and money always need your Do it.",
      voice: "Talk to your managers: the mic, conversation mode, spoken replies and the services behind them.",
      managers: "How managers run and recover.",
      budget: "Spend limits and routing.",
      models: "The model behind each tier, kept on the newest unless you pin one.",
      "claude-code": "The Claude Code program, its settings and its library.",
      market: "The markets you trust for agents.",
      feedback: "Where bug reports and ideas go, the reports still waiting and an optional inbox.",
      system: "The background service and who may reach the dashboard.",
    },
  },
  {
    sections: {
      general: "General", notifications: "Notifications", messages: "Messages", voice: "Voice", managers: "Managers", protection: "Protection",
      budget: "Budget", models: "Models", "claude-code": "Claude Code", market: "Market", feedback: "Feedback", system: "System",
    },
    protectionAbout: "Apa yang Claude lakukan sendiri dan apa yang ditanyakannya dulu kepada Anda.",
    protection: { label: "Protection", help: "Preset, mode, pilihan per tindakan, tidur, dan wewenang." },
    managerApprovals: { label: "Manager menjawab helper", help: "Manager boleh menjawab permintaan izin helper-nya sendiri, disertai alasan. Setiap jawaban dicatat; Anda tetap bisa menjawab lebih dulu." },
    managerApprovalGraceMin: { label: "Waktu tunggu jawaban manager", help: "Berapa menit permintaan helper menunggu managernya saat Anda tidur sebelum ditolak (1 sampai 10)." },
    logDetail: { label: "Rincian log", help: "Yang dicatat Log untuk tiap tindakan: lengkap, dasar (nama saja), atau mati (hanya siapa, jenisnya, dan hasilnya)." },
    logValues: { full: "lengkap", basic: "dasar", off: "mati" },
    nameValues: { people: "Orang (bawaan)", en: "Hewan, Inggris", id: "Hewan, Indonesia" },
    about: {
      general: "Tampilan, bahasa, privasi, dan pembaruan.",
      notifications: "Cara manager memberi kabar: Telegram, suara, dan peringatan.",
      messages: "Manager Anda boleh bicara dengan orang yang Anda hubungkan tentang proyek bersama; kerja, file, command, secret, dan uang selalu butuh persetujuan Anda.",
      voice: "Bicara dengan manager Anda: mic, mode percakapan, balasan suara, dan layanan di baliknya.",
      managers: "Cara manager berjalan dan pulih.",
      budget: "Batas biaya dan routing.",
      models: "Model di balik tiap tier, selalu yang terbaru kecuali Anda menguncinya.",
      "claude-code": "Program Claude Code, pengaturannya, dan library-nya.",
      market: "Market agent yang Anda percaya.",
      feedback: "Tujuan laporan bug dan ide, laporan yang masih menunggu, dan inbox opsional.",
      system: "Layanan latar belakang dan siapa yang boleh membuka dashboard.",
    },
  },
);
type SaidId = "protection" | "managerApprovals" | "managerApprovalGraceMin" | "logDetail";
/** An entry whose label and help are read in the current language each time. */
const said = (id: SaidId, e: SettingEntry): SettingEntry =>
  Object.defineProperties(e, { label: { get: () => SAY()[id].label, enumerable: true }, help: { get: () => SAY()[id].help, enumerable: true } });
const section = <I extends keyof ReturnType<typeof SAY>["about"]>(id: I) =>
  ({ id, get description(): string { return SAY().about[id]; }, get label(): string { return SAY().sections[id]; } });

// Settings hub (PLAN/plan.settings.md, docs/plans/settings-cleanup-t654.md): its sections and every entry in them. Type, range and default of a config.json key
// come from GET /api/config; this file only says where a setting lives on the page and how to find it.

/** Typing into terminals from a paired device (`terminalInput: paired`). On hold by owner order on 2026-12-11: phone development is not stable.
 *  Adding devices (System › Other devices) came back without it; flip this to offer the rest again. */
export const PHONE_UI_ENABLED = false;

/** The choices to offer for a config key: the `paired` terminal-input choice is left out while phone pairing is on hold, unless it is the saved value. */
export const visibleValues = (key: string, values: readonly string[], current: unknown): readonly string[] =>
  !PHONE_UI_ENABLED && key === "terminalInput" ? values.filter((v) => v !== "paired" || v === current) : values;

/** The words shown for a config choice whose stored value is a code ("en"); other choices show as stored. */
export const valueLabel = (key: string, value: string): string => {
  if (key === "nameStyle") return (SAY().nameValues as Readonly<Record<string, string>>)[value] ?? value;
  return key === "logDetail" ? ((SAY().logValues as Readonly<Record<string, string>>)[value] ?? value) : value;
};

export const SECTIONS = [
  section("general"),
  section("notifications"),
  section("messages"),
  section("voice"),
  section("managers"),
  { id: "protection" as const, get label(): string { return SAY().sections.protection; }, get description(): string { return SAY().protectionAbout; } },
  section("budget"),
  section("models"),
  section("claude-code"),
  section("market"),
  section("feedback"),
  section("system"),
] as const;

export type SectionId = (typeof SECTIONS)[number]["id"];

export interface SettingEntry {
  /** Stable id, used in `?focus=` and as the element id `setting-<id>`. */
  id: string;
  section: SectionId;
  label: string;
  help: string;
  keywords?: readonly string[];
  /** Where the value lives. */
  store: "config" | "browser" | "dashboard" | "claude" | "policy" | "devices" | "markets" | "service" | "release" | "vault";
  /** Who sees a change: everyone using this computer, or this browser only. */
  scope: "machine" | "browser";
  /** What a change needs: nothing, a writable dashboard, or a writable dashboard opened on this computer. */
  gate: "none" | "write" | "local";
  /** A plain config.json key shown with the generic row. */
  configKey?: string;
  /** The generic row shows this instead of the control for the key's type: `language` = a list of languages to search. */
  control?: "language";
  /** config.json keys an existing component changes. */
  covers?: readonly string[];
  /** Sub-heading inside the section. */
  group?: string;
  /** Rare: shown inside the section's collapsed Advanced fold. */
  advanced?: true;
  /** Shown only while this exists: `remotes` = at least one remote machine is registered. */
  when?: "remotes";
  /** Nested controls with a label of their own: each is a ⌘K row and a `?focus=<id>` target (`data-spot="<id>"` on the page). */
  spots?: readonly { id: string; label: string; keywords?: readonly string[] }[];
}

/** Whether to show an entry now. Remote-only ones need a remote (unknown counts as present); Terminal input needs phone pairing, or a saved "paired". */
export const entryShown = (e: SettingEntry, remotes: boolean | undefined, saved?: unknown, autopilot?: boolean): boolean =>
  !(e.when === "remotes" && remotes === false) && !(e.configKey === "terminalInput" && !PHONE_UI_ENABLED && saved !== "paired")
  && !(autopilot === false && e.section === "managers" && e.configKey && !e.advanced); // Autopilot off hides the rows under it (Keep going, ...)

const cfg = (section: SectionId, configKey: string, label: string, help: string, keywords?: readonly string[], more: Partial<SettingEntry> = {}): SettingEntry =>
  ({ id: configKey, section, label, help, keywords, store: "config", scope: "machine", gate: "local", configKey, ...more });
const ADV = { advanced: true } as const;

const ALL: readonly SettingEntry[] = [
  { id: "theme", section: "general", label: "Theme", help: "Light, dark, or follow the system.", keywords: ["dark", "light", "appearance", "mode", "tampilan"], store: "browser", scope: "browser", gate: "none" },
  { id: "copy-select", section: "general", label: "Copy selected text", help: "On: text you select in a chat, a document or a terminal is copied at once. Off: it is copied only when you ask. Saved in this browser only.", keywords: ["clipboard", "selection", "select", "copy"], store: "browser", scope: "browser", gate: "none" },
  { id: "manager-drive", section: "general", label: "Manager can drive this dashboard", help: "A manager may open pages, point at things and click for you here; you see its cursor and can Undo or Stop. Saved in this browser only.", keywords: ["drive", "control", "click", "open", "show", "point", "manager", "cursor", "hands"], store: "browser", scope: "browser", gate: "none" },
  cfg("general", "ownerLanguage", "Managers write to me in", "The language every manager and helper writes to you in. Follow my messages answers in the language you write.", ["language", "locale", "reply", "indonesian", "owner"], { group: "Language", control: "language" }),
  cfg("general", "ownerAddress", "How managers address you", "A title such as Bu, Mbak or Kak; \"Anda\" or \"you\" means no title. Empty: not asked yet.", ["address", "title", "honorific", "call", "pak", "bu", "owner"], { group: "Language" }),
  cfg("general", "ownerName", "Your first name", "Used now and then so managers sound warmer. Empty: unknown. Stays on this computer.", ["name", "nickname", "call", "owner"], { group: "Language" }),
  cfg("general", "nameStyle", "Name style", "The names managers and terminals get: people (default; terminals get fruit), or animals in English or Indonesian. Names already given stay, except that animal names you did not choose move over once at the next start.", ["name", "names", "people", "english", "indonesian", "animal", "fruit", "language"], { group: "Language" }),
  { id: "privacy", section: "general", label: "Privacy mode", help: "Hide machine details now, for screenshots. Ends when the dashboard restarts.", keywords: ["screenshot", "hide"], store: "dashboard", scope: "machine", gate: "write" },
  cfg("general", "dashboardPrivacy", "Always start in privacy mode", "Turn privacy mode on every time the dashboard starts.", ["screenshot", "hide", "start"]),
  cfg("general", "storePromptText", "Keep prompt text", "Store the text of prompts in the local database; off keeps metadata only.", ["privacy", "database"]),
  cfg("general", "browserHistoryDays", "Browser history kept", "Days a closed browser session's log and page thumbnails are kept (1 to 365).", ["browser", "history", "retention", "thumbnail", "days"], ADV),
  cfg("general", "browserBlockAds", "Block ads and trackers in agents' browsers", "Pages open faster and use less memory. Your own browsers are never changed. Applies to browsers opened after the change.", ["browser", "ads", "trackers", "adblock", "iklan", "blokir"]),
  { id: "about", section: "general", label: "About and updates", help: "Versions of claude-manager and Claude Code, and whether a newer release exists.", keywords: ["version", "update", "release"], store: "release", scope: "machine", gate: "none" },

  { id: "telegram", section: "notifications", label: "Telegram", help: "Get notifications and talk to your manager from Telegram.", keywords: ["telegram", "bot", "chat", "notification", "afk", "quiet hours", "screenshot", "remote link", "reminder", "morning summary", "close apps"], store: "config", scope: "machine", gate: "local", covers: ["telegram.enabled", "telegram.kinds", "telegram.quietHours", "telegram.summaryEveryMin", "telegram.managerId", "telegram.screenshots", "telegram.screenshotDirs", "telegram.screenshotDefaults", "telegram.reminders", "telegram.morning"], group: "Telegram" },
  { id: "sounds", section: "notifications", label: "Sounds", help: "A sound of its own for each: Claude asks for permission, a message needs your yes or no, a message for a manager, a private chat message, a report appears, a turn ends, all tasks are done, a browser opens.", keywords: ["sound", "audio", "notification", "volume", "afplay", "ring", "confirmation"], store: "config", scope: "machine", gate: "write", covers: [...Object.values(SOUND_KEYS), "soundVolume"], group: "Sounds",
    spots: EVENTS.map((e) => ({ id: soundSpot(e.id), label: `Sound: ${e.label}` })) },
  { id: "message-popup", section: "notifications", label: "Message pop-up", help: "A card on this page when a message arrives from another device. Saved in this browser only.", keywords: ["message", "popup", "pop-up", "dialog", "card", "friend", "notification"], store: "browser", scope: "browser", gate: "none", group: "Messages" },
  { id: "message-system", section: "notifications", label: "System notification", help: "Also tell me through the browser while this tab is in the background. Saved in this browser only.", keywords: ["message", "browser", "desktop", "background", "permission", "notification"], store: "browser", scope: "browser", gate: "none", group: "Messages" },
  { id: "message-text", section: "notifications", label: "Show message text", help: "Off: notifications say who wrote, not what. Privacy mode hides the text too. Saved in this browser only.", keywords: ["message", "text", "preview", "hide", "privacy", "notification"], store: "browser", scope: "browser", gate: "none", group: "Messages" },
  cfg("notifications", "notifyCommand","Notification command", "Program and arguments run for a notification; none uses the OS notifier.", ["notify", "alert"], ADV),
  cfg("notifications", "nodes.escalateAfterMin", "Escalate node reports", "Minutes before an unread node blocker, approval or alert sends you a notification; none turns it off.", ["node", "remote", "escalate"], { ...ADV, when: "remotes" }),

  { id: "messages-stop", section: "messages", label: "Stop all messages", help: "Stop every manager message at once, or let them flow again.", keywords: ["message", "stop", "pause", "resume", "halt"], store: "dashboard", scope: "machine", gate: "local" },
  { id: "messages-audit", section: "messages", label: "Message audit log", help: "Who let which message through or turned it away.", keywords: ["message", "audit", "log", "history", "review"], store: "dashboard", scope: "machine", gate: "none" },

  { id: "voice", section: "voice", label: "Spoken updates", help: "A short spoken update when a manager is done or needs you, played in a browser tab or on this computer while you are away.", keywords: ["voice", "speak", "speech", "tts", "audio", "away", "spoken", "manager voice"], store: "config", scope: "machine", gate: "local", covers: ["voice.enabled", "voice.where", "voice.awayMin", "voice.maxPerHour", "voice.whenPresent"], group: "Spoken updates",
    spots: [
      { id: "voice-present", label: "Also speak while I'm at the screen", keywords: ["present", "screen", "active"] },
    ] },
  // The status line at the top of Voice and its checks under More voice settings (voice.status.tsx), not under Spoken updates.
  { id: "voice-status", section: "voice", label: "Voice status", help: "Whether voice works now and what is missing; who hears you, who speaks, this month's cost; test it all or try the mic.", keywords: ["status", "ready", "working", "health"], store: "dashboard", scope: "machine", gate: "local",
    spots: [
      { id: "voice-test", label: "Test everything", keywords: ["test", "check", "try", "play", "speak", "test voice"] },
      { id: "voice-try-mic", label: "Try the mic", keywords: ["mic", "microphone", "record", "hear", "test mic"] },
    ] },
  // Voice step 1 Connect: a tab per provider (voice.step.connect.tsx); a link to a spot opens its tab.
  { id: "speech-providers", section: "voice", label: "Providers", help: "Connect the services that turn your voice into text and speak updates: key, address and a free connection test.", keywords: ["speech providers", "speech", "stt", "tts", "openai", "openrouter", "listen", "mic", "microphone", "talk", "conversation", "transcribe", "connect", "test connection"], store: "config", scope: "machine", gate: "local", covers: ["speech.customOpen", "speech.baseUrls.openai", "speech.baseUrls.openrouter", "voice.baseUrl"], group: "Speech providers",
    spots: [
      { id: "speech-openai", label: "OpenAI key (listening and speaking)", keywords: ["openai", "key", "address", "test connection", "whisper", "listen", "speak", "mic", "microphone", "talk", "conversation", "voice note"] },
      { id: "speech-openrouter", label: "OpenRouter key (listening and speaking)", keywords: ["openrouter", "key", "address", "test connection", "fallback", "listen", "speak"] },
      { id: "speech-server", label: "Custom server key", keywords: ["custom", "server", "key", "token", "secret", "api", "tts", "speak", "nguomong", "speech server"] },
      { id: "voice-server", label: "Custom server address", keywords: ["custom", "server", "address", "url", "no key", "openai", "nguomong", "speech server"] },
    ] },
  // Step 2 Try (voice.step.try.tsx); a link to a spot switches to its use.
  { id: "voice-try", section: "voice", label: "Try a voice model", help: "Record a few seconds or type a sentence with any provider's model and voice, with the price first. Trying changes nothing.", keywords: ["try", "compare"], store: "dashboard", scope: "machine", gate: "local", group: "Speech providers",
    spots: [
      { id: "speech-try-listen", label: "Try listening", keywords: ["try", "record", "upload", "transcript", "compare", "stt"] },
      { id: "speech-try-speak", label: "Try speaking", keywords: ["try", "speak", "hear", "sentence", "tts", "play"] },
    ] },
  // Step 3 Use (voice.step.use.tsx): one line each; a link opens it.
  { id: "speech-listen", section: "voice", label: "Speech to text (listens to you)", help: "The provider and model that write down what you say, with their prices.", keywords: ["listening", "stt", "whisper", "transcribe", "model", "price", "listen", "mic"], store: "config", scope: "machine", gate: "local",
    covers: ["speech.livePreview", "speech.live", "speech.monthlyCapUsd", "speech.primary.listen", "speech.models.listen.openai", "speech.models.listen.openrouter", "speech.models.listen.server"], group: "Speech providers",
    spots: [
      { id: "speech-live-cap", label: "Monthly limit for live words", keywords: ["limit", "cap", "cost", "budget", "month", "openai", "live"] },
      { id: "speech-live", label: "Live words: who writes them while I speak", keywords: ["live", "show words", "browser", "openai", "preview", "realtime", "real time", "words", "text", "dictate", "interim", "while talking", "mic"] },
      { id: "speech-model-listen", label: "Listening model and price", keywords: ["stt", "whisper", "model", "price", "cost"] },
    ] },
  { id: "speech-speak", section: "voice", label: "Text to speech (speaks to you)", help: "The provider, model and voice that speak to you, with their prices and languages.", keywords: ["speaking", "tts", "model", "price", "voice", "female", "male", "speak", "language"], store: "config", scope: "machine", gate: "local",
    covers: ["speech.primary.speak", "speech.models.speak.openai", "speech.models.speak.openrouter", "speech.voices.openai", "speech.voices.openrouter", "voice.model", "voice.voice", "voice.lang"], group: "Speech providers",
    spots: [
      { id: "speech-model-speak", label: "Speaking model and price", keywords: ["tts", "model", "price", "cost"] },
      { id: "speech-voice", label: "Voice (female, male)", keywords: ["voice", "female", "male", "sample", "preview", "tts"] },
      { id: "voice-lang", label: "Spoken language", keywords: ["language", "indonesian", "english", "speak"] },
    ] },
  { id: "speech-auto", section: "voice", label: "Fallback order", help: "Which provider takes over when one fails: automatic, or your own order for listening and speaking.", keywords: ["automatic", "auto", "order", "my order", "priority", "fallback", "first", "if one fails"], store: "config", scope: "machine", gate: "local", covers: ["speech.listen", "speech.speak", "speech.auto"], group: "Speech providers" },
  { id: "voice-cues", section: "voice", label: "Sound cues", help: "The short sounds of conversation mode (your turn, sent, paused, listening again): robot bleeps, soft tones or off, for all or one by one.", keywords: ["cue", "beep", "bleep", "ting", "tone", "robot", "soft", "sound", "conversation", "pause", "resume"], store: "config", scope: "machine", gate: "local",
    covers: ["speech.cues.set", "speech.cues.turn", "speech.cues.sent", "speech.cues.pause", "speech.cues.resume"], group: "Speech providers",
    spots: [
      { id: "voice-cues-set", label: "Sound cue set (robot, soft, off)", keywords: ["robot", "soft", "off", "beep", "tone", "set"] },
    ] },
  { id: "voice-bargein", section: "voice", label: "Interrupt by talking", help: "In conversation mode the mic stays open while a reply is read out: start talking and the reply stops and listens to you. Space, Esc or a tap on the companion or subtitles also stops it. Works best with earphones or a browser with good echo cancellation.", keywords: ["interrupt", "barge in", "talk over", "cut", "stop reply", "selah", "conversation", "echo"], store: "config", scope: "machine", gate: "local",
    covers: ["speech.bargeIn"], group: "Speech providers" },
  { id: "voice-leave", section: "voice", label: "End conversation when I leave the tab", help: "Off: a conversation keeps reading the reply aloud and listening while you switch to another tab, window or dashboard page. On: switching to another tab or window ends it.", keywords: ["tab", "leave", "background", "hidden", "switch", "conversation", "end", "keep talking"], store: "config", scope: "machine", gate: "local",
    covers: ["speech.endOnLeave"], group: "Speech providers" },
  { id: "voice-subtitles", section: "voice", label: "Subtitles", help: "While a reply is read out, show it above the message box with the word being spoken lit, and keep the chat on that message. Saved in this browser only.", keywords: ["subtitle", "subtitles", "caption", "captions", "karaoke", "highlight", "read along", "conversation", "spoken reply"], store: "browser", scope: "browser", gate: "none" },
  { id: "voice-companion", section: "voice", label: "Companion", help: "Show your manager as a floating companion on every page: start or stop a conversation from it, and read what it says in its speech bubble. Saved in this browser only.", keywords: ["companion", "avatar", "floating", "mascot", "assistant", "conversation", "speech bubble", "picture in picture"], store: "browser", scope: "browser", gate: "none" },

  { id: "autopilot", section: "managers", label: "Autopilot", help: "Managers recover by themselves and clean up after agents.", keywords: ["recover", "resume"], store: "config", scope: "machine", gate: "write", covers: ["autopilot"] },
  cfg("managers", "drive", "Keep going", "A manager that stops with open tasks and nothing running is nudged to continue (at most every 20 minutes).", ["drive", "idle", "tasks", "nudge", "wake", "keep managers going"]),
  cfg("managers", "hostMaxManagers", "Managers at once", "How many managers may run at the same time. Auto for this machine.", ["limit", "concurrency"], ADV),
  cfg("managers", "brainMirrorToAutoMemory", "Mirror brain to auto memory", "Copy a project's brain into Claude Code's auto memory.", ["brain", "memory", "ingatan"], ADV),
  cfg("managers", "memoryLatelyHidden", "Lately lines left out", "Lines of what you did lately that managers are not told.", ["brain", "memory", "lately", "ingatan"], ADV),

  said("protection", { id: "protection", section: "protection", label: "", help: "", keywords: ["policy", "preset", "sleep", "authority", "permissions", "izin", "tidur", "wewenang", "kebijakan"], store: "policy", scope: "machine", gate: "write" }),
  said("managerApprovals", cfg("protection", "managerApprovals", "", "", ["approve", "approval", "permission", "worker", "helper", "sleep", "setuju", "izin", "pembantu", "tidur", "perlindungan"])),
  said("managerApprovalGraceMin", cfg("protection", "managerApprovalGraceMin", "", "", ["grace", "timeout", "sleep", "tunggu", "tidur"], ADV)),
  said("logDetail", cfg("protection", "logDetail", "", "", ["audit", "logs", "record", "command", "catatan", "rekam", "perintah"], ADV)),

  { id: "budget", section: "budget", label: "Budget and routing", help: "Daily and weekly spend limits, whether cut work goes on by itself, helper routing and the plan-mode guard.", keywords: ["spend", "limit", "usd", "cost", "routing", "plan guard", "go on", "pause", "midnight"], store: "config", scope: "machine", gate: "write", covers: ["smart.routing", "smart.planGuard", "smart.goOn.afterAdd", "smart.goOn.newDay", "smart.budget.enabled", "smart.budget.dailyUsd", "smart.budget.weeklyUsd"] },

  { id: "models", section: "models", label: "Tier models", help: "The model behind each tier, kept on the newest unless you pin one.", keywords: ["tier", "opus", "sonnet", "haiku", "model", "newest", "latest", "pin", "think", "work", "basic", "hierarchy"], store: "config", scope: "machine", gate: "write", covers: TIER_ORDER.filter((t) => t !== "other").map((t) => `tiers.${t}`),
    spots: [
      { id: "models-check", label: "Check for new models", keywords: ["check", "refresh", "new", "update", "catalog", "list"] },
      { id: "models-hierarchy", label: "Who runs on which model", keywords: ["hierarchy", "hierarki", "main agent", "lanes", "owner", "agents", "tier"] },
    ] },

  { id: "statusline", section: "claude-code", label: "Status line", help: "The claude-manager line under Claude Code's prompt: model, project, context, limits and helpers. On by default.", keywords: ["statusline", "status bar", "footer", "context", "on", "off", "show", "hide"], store: "claude", scope: "machine", gate: "write" },
  { id: "claude", section: "claude-code", label: "Claude Code", help: "Connection, location, settings.json, plugins, MCP, hooks, skills, commands and CLAUDE.md.", keywords: ["path", "binary", "login", "plugins", "mcp", "hooks", "skills", "commands", "claude.md"], store: "claude", scope: "machine", gate: "write", covers: ["claudePath"] },

  cfg("market", "marketAgentPublish", "Let the manager publish with my token", "The manager can publish and update your bots and divisions under your account, and every publish is logged. On by default.", ["publish", "manager", "market", "token"]),
  { id: "markets", section: "market", label: "Markets", help: "Trusted markets and the key pinned for each.", keywords: ["agents", "signature", "key"], store: "markets", scope: "machine", gate: "write" },

  // Feedback: keywords are plain words only; no entry ever holds a token value.
  cfg("feedback", "feedbackUrl", "Feedback server", "Where bug reports and ideas are sent. Reports go there, so use a server you trust.", ["feedback", "bug", "idea", "report", "url", "address"], ADV),
  { id: "feedback-test", section: "feedback", label: "Check the server", help: "Asks the server whether it is up, without sending anything.", keywords: ["feedback", "test", "health", "unreachable"], store: "dashboard", scope: "machine", gate: "local" },
  { id: "feedback-reader", section: "feedback", label: "Reader token (optional)", help: "Shows Inbox › Feedback, the reports for the projects of this computer. Reports are sent without it. Saved in the secret vault and never shown again.", keywords: ["feedback", "token", "reader", "inbox", "secret"], store: "vault", scope: "machine", gate: "local" },
  { id: "feedback-queue", section: "feedback", label: "Waiting reports", help: "Reports that are not delivered yet, why, and when they are tried again.", keywords: ["feedback", "queue", "waiting", "retry", "send now"], store: "dashboard", scope: "machine", gate: "local" },

  { id: "service", section: "system", label: "Background service", help: "Start claude-manager at login and keep it running.", keywords: ["launchd", "login", "restart", "daemon"], store: "service", scope: "machine", gate: "write" },
  { id: "devices", section: "system", label: "Other devices", help: "Computers and phones that may open this dashboard, over Tailscale or your own network.", keywords: ["phone", "laptop", "add a device", "pair", "paired devices", "tailscale", "remove", "revoke", "qr"], store: "devices", scope: "machine", gate: "write" },
  cfg("system", "autoUpdate", "Update automatically", "Install new releases by itself once they are a day old and nothing is running; you get a notice when it is done.", ["update", "upgrade", "release", "version"]),
  cfg("system", "linkPreviews", "Link previews", "Show the title and a short quote when you point at a link the chat already looked up.", ["link", "preview", "hover"]),
  cfg("system", "dashboardHost", "Dashboard address", `Address the dashboard binds; 0.0.0.0 reaches every interface.`, ["host", "bind", "network", "access"], ADV),
  cfg("system", "dashboardPort", "Dashboard port", "Port of the dashboard.", ["port", "access"], ADV),
  cfg("system", "allowedHosts", "Allowed host names", "Extra Host names the dashboard answers to, such as a proxy's name.", ["proxy", "host", "access"], ADV),
  cfg("system", "allowedOrigins", "Allowed origins", "Extra origins that may write.", ["cors", "origin", "access"], ADV),
  cfg("system", "terminalInput", "Terminal input", PHONE_UI_ENABLED ? "Who may type into a terminal manager: this computer only, or paired devices too." : "Who may type into a terminal manager: this computer only, or other machines too.", ["terminal", "typing"], ADV),
];

const spotText = (e: SettingEntry): EntryText => ({ label: e.label, help: e.help, ...(e.spots ? { spots: Object.fromEntries(e.spots.map((s) => [s.id, s.label])) } : {}) });
/** The entries' words by entry id; the Protection ones are in SAY. */
const TEXT = words(Object.fromEntries(ALL.filter((e) => ENTRY_TEXT_ID[e.id]).map((e) => [e.id, spotText(e)])), ENTRY_TEXT_ID);

/** `e` with its label, help and spot labels read in the current language each time. */
function inLanguage(e: SettingEntry): SettingEntry {
  if (!ENTRY_TEXT_ID[e.id]) return e;
  const en = spotText(e);
  const now = (): EntryText => TEXT()[e.id] ?? en;
  const spots = e.spots?.map((s) => Object.defineProperty({ ...s }, "label", { get: () => now().spots?.[s.id] ?? en.spots![s.id]!, enumerable: true }));
  return Object.defineProperties({ ...e, ...(spots ? { spots } : {}) }, { label: { get: () => now().label, enumerable: true }, help: { get: () => now().help, enumerable: true } });
}

export const ENTRIES: readonly SettingEntry[] = ALL.map((e) => (e.section === "protection" ? e : inLanguage(e)));

/** An entry's titles and descriptions in both languages: search matches either, whatever the page shows. */
export const namesOf = (e: SettingEntry): readonly string[] => [SAY("en"), SAY("id")].flatMap((t) => [t.sections[e.section], ...(e.id in t ? [t[e.id as SaidId].label, t[e.id as SaidId].help] : [])])
  .concat([TEXT("en")[e.id], TEXT("id")[e.id]].flatMap((t) => (t ? [t.label, t.help, ...Object.values(t.spots ?? {})] : [])));

export const isSettingsSection = (x: string | null | undefined): x is SectionId => SECTIONS.some((s) => s.id === x);

export const sectionOf = (id: SectionId) => SECTIONS.find((s) => s.id === id)!;

/** Ids of controls in the Voice cards that are not ⌘K rows (voice-key, voice-browser, speech-<provider>): their old Notifications links land on Voice. */
const VOICE_SPOT = /^(?:voice|speech)-/;
/** Ids of the message switches that left the page (messages-direct, messages-wait, ...): old links to them land on Messages. */
const MESSAGES_SPOT = /^messages-/;

/** The section holding a `?focus=` target: an entry id or one of its spot ids. */
export const focusSection = (id: string | null): SectionId | undefined =>
  id ? (ENTRIES.find((e) => e.id === id || e.spots?.some((s) => s.id === id))?.section ?? (VOICE_SPOT.test(id) ? "voice" : MESSAGES_SPOT.test(id) ? "messages" : undefined)) : undefined;

/** Whether an entry is on this dashboard at all, before config is known (searchSettings applies the same rules with values). */
export const entryOnDashboard = (e: SettingEntry): boolean => entryShown(e, undefined);

/** Every config.json key an entry gives a home to. */
export const keysOf = (e: SettingEntry): readonly string[] => [...(e.configKey ? [e.configKey] : []), ...(e.covers ?? [])];

/** The Indonesian names sections had before they became English: a person may still type them. */
const OLD_NAMES: Partial<Record<SectionId, string>> = {
  general: "umum", notifications: "notifikasi", messages: "pesan", voice: "suara", protection: "perlindungan",
  budget: "anggaran", market: "pasar", feedback: "masukan", system: "sistem",
};

/** Entries whose label, help, keywords or keys, or a server row's key and summary, have a word starting with every word of `q`. Entries hidden right now (see `entryShown`) are left out. */
export function searchSettings(q: string, rows: readonly { key: string; summary: string; value?: unknown }[] = [], remotes?: boolean): SettingEntry[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const summary = new Map(rows.map((r) => [r.key, r.summary]));
  const value = new Map(rows.map((r) => [r.key, r.value]));
  const autopilot = value.get("autopilot");
  return ENTRIES.filter((e) => {
    if (!entryShown(e, remotes, e.configKey ? value.get(e.configKey) : undefined, typeof autopilot === "boolean" ? autopilot : undefined)) return false;
    const keys = keysOf(e);
    const hay = [...namesOf(e), OLD_NAMES[e.section] ?? "",...(e.keywords ?? []), ...keys,...keys.map((k) => summary.get(k) ?? "")].join(" ").toLowerCase();
    return words.every((w) => wordStart(hay, w));
  });
}

/** Whether `w` starts a word of `hay` ("mic" hits "microphone", but "phone" does not). */
function wordStart(hay: string, w: string): boolean {
  for (let i = hay.indexOf(w); i >= 0; i = hay.indexOf(w, i + 1)) if (i === 0 || !/[a-z0-9]/.test(hay[i - 1]!)) return true;
  return false;
}
