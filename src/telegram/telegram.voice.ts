import type { OutItem } from "./telegram.types.ts";

/** What the manager voice uses of the Telegram host: only whether the owner is there (it sends no audio to Telegram). */
export interface VoiceHost {
  /** When the owner last wrote to the bot (epoch ms); null if not since this host started. */
  ownerActiveAt(): number | null;
}

/** A voice item tap: hands each outgoing item (text masked) to the voice engine; its failure never stops the push. */
export function voiceTap(voice: ((item: OutItem) => void) | undefined, redact: (text: string) => string, log: (line: string) => void): (item: OutItem) => void {
  return (item) => {
    if (!voice) return;
    try {
      voice({ ...item, text: redact(item.text) });
    } catch (err) {
      log(`telegram: the voice tap failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
}
