import type { Mic } from "@/lib/conversation.mic.ts";
import { createServerPreview, startLivePreview, type LivePreview } from "@/lib/live.fallback.ts";
import { liveFromSettings } from "@/lib/live.options.ts";
import { liveWordsOn, liveWordsWanted } from "@/lib/live.words.ts";
import { previewSend } from "@/lib/mic.record.ts";

// Live words for one listening turn of the conversation mic: OpenAI's live transcription when the owner chose it (live.words.ts), else the
// browser's recognition, else (missing or failing, e.g. a Chromium browser without Google's speech service) the recording so far through the
// listening provider, the same fallback as the chat mic (live.fallback.ts). Gated on the voice detector: nothing is sent before the owner
// speaks, so a quiet room is never billed.

/** Starts them on the turn's open mic; null when the owner turned live words off, or `mic` is gone once the settings are read. */
export async function startConvLive({ mic, onText, onReason }: {
  mic: () => Mic | null;
  onText: (text: string) => void;
  onReason: (line: string) => void;
}): Promise<LivePreview | null> {
  const browser = await liveFromSettings();
  const openAi = browser !== null && (await liveWordsWanted());
  const m = mic();
  if (!browser || !m) return null;
  const type = m.rec.mimeType || "audio/webm";
  const p = startLivePreview({
    live: openAi ? liveWordsOn(m.source) : null,
    browser,
    gated: true,
    // recAt: the recording starts over after a long quiet.
    server: (cb) => createServerPreview({ ...cb, type, send: (clip) => previewSend(clip, (Date.now() - m.recAt) / 1000) }),
    onText,
    onReason,
  });
  m.chunks.forEach((c) => p.add(c)); // what this turn recorded so far (timeslice chunks from the start, so the joined file is valid)
  return p;
}
