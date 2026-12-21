/** One owner notice the voice may speak. `key` dedupes it; `at` is epoch ms. */
export interface VoiceItem {
  key: string;
  kind: "done" | "ask" | "alert";
  /** Name of the manager it comes from. */
  who: string;
  /** Plain text, already redacted by the caller. */
  text: string;
  at: number;
}

export type VoiceRoute = "text" | "computer" | "browser" | "telegram";
export type VoiceLang = "id" | "en";
