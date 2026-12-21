import { createServerPreview, startLivePreview, type LivePreview } from "@/lib/live.fallback.ts";
import type { Live } from "@/lib/live.transcript.ts";
import type { MicResult } from "@/lib/mic.record.ts";

// Live words for one listening turn of the conversation mic: the browser's recognition first, else (missing or failing, e.g. a Chromium
// browser without Google's speech service) the recording so far through the listening provider, the same fallback as the chat mic
// (live.fallback.ts). Gated on the voice detector: nothing is sent before the owner speaks, so a quiet room is never billed.

export function startConvLive({ browser, chunks, type, recAt, send, onText, onReason }: {
  browser: Live;
  /** What this turn recorded so far (timeslice chunks from the start, so the joined file is valid). */
  chunks: readonly Blob[];
  type: string;
  /** When the current recording started (it starts over after a long quiet). */
  recAt: () => number;
  send: (clip: Blob, seconds: number) => Promise<MicResult>;
  onText: (text: string) => void;
  onReason: (line: string) => void;
}): LivePreview {
  const p = startLivePreview({
    browser,
    gated: true,
    server: (cb) => createServerPreview({ ...cb, type, send: (clip) => send(clip, (Date.now() - recAt()) / 1000) }),
    onText,
    onReason,
  });
  chunks.forEach((c) => p.add(c));
  return p;
}
