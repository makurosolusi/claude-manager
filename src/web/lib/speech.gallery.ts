import type { ModelsAnswer, SpeechVoice } from "../../speech/speech.types.ts";
import type { PreviewCard } from "@/lib/speech.preview.play.ts";

// Settings › Voice › Your voice (pure): this computer's speaking voices as cards. The components draw them; nothing here fetches or plays.

/** One voice as the page shows it. `voice` is the id that is played and saved. */
export interface VoiceCard extends PreviewCard {
  gender: SpeechVoice["gender"];
  style: string | null;
  inUse: boolean;
}

/** Every voice of the model that speaks, in the model's own order, so a card never moves when another one is picked. */
export const voiceCards = (a: ModelsAnswer): VoiceCard[] => a.models.filter((m) => m.role === "speak").flatMap((m) => m.voices.map((v) => ({
  key: `${m.provider}|${m.id}|${v.id}`, id: m.provider, model: m.id, modelName: m.name, voice: v.id, name: v.name ?? v.label,
  gender: v.gender, style: v.style ?? null, inUse: a.using?.voice === v.id,
})));
