import { Volume2 } from "lucide-react";
import { useState } from "react";
import { SPEECH_WORDS, togglePause } from "@/components/speech.buttons.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { ACTION } from "@/components/workspace.message.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { askPassage, dropAsk } from "@/lib/reading.follow.ts";
import { useReading } from "@/lib/reading.use.ts";
import { askSpeech, dropSpeechAsk } from "@/lib/voice.browser.ts";
import { readAloud, type ReadPart } from "@/lib/voice.client.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { read: "Read aloud", failed: "This answer could not be read aloud." },
  { read: "Bacakan", failed: "Jawaban ini tidak bisa dibacakan." },
);

/** Beside Copy under a finished answer: reads it aloud, also with spoken replies off; while it is read, the same button is Pause or Go on. */
export function ReadAloud({ managerId, parts }: { managerId: string; parts: ReadPart[] }) {
  const ids = parts.map((p) => p.id);
  const state = useReading(ids);
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  const t = SAY(), say = SPEECH_WORDS();
  const start = async () => {
    setBusy(true);
    setWhy(null);
    askPassage(ids); // the view goes to it when it starts
    try {
      askSpeech(ids); // he hears it also with voice switched off here
      const got = await readAloud(managerId, parts);
      if (!got.spoken) { dropAsk(); dropSpeechAsk(); setWhy(got.why || t.failed); }
    } catch (err) {
      dropAsk();
      dropSpeechAsk();
      setWhy(err instanceof Error && err.message ? err.message : t.failed);
    } finally {
      setBusy(false);
    }
  };
  const label = state === "paused" ? say.goOn : state ? say.pause : t.read;
  return (
    <>
      <Tooltip side="bottom" content={label}>
        <button type="button" aria-label={label} aria-busy={busy || undefined} disabled={busy} onClick={() => { if (state) togglePause(); else void start(); }} className={`${ACTION} disabled:opacity-50`}>
          {/* Always the speaker, lit while it reads: Play and Pause are on the mark above, and a second one here asks which of them counts. */}
          <Volume2 aria-hidden className={`size-4 ${state && state !== "paused" ? TONE_CLASSES.info.text : ""}`} />
        </button>
      </Tooltip>
      {why && <p role="alert" className="order-last basis-full pl-2 text-xs text-tone-danger-fg max-sm:pl-3.5">{why}</p>}
    </>
  );
}
