import { TryListen, TrySpeak } from "@/components/speech.try.tsx";
import { Step } from "@/components/voice.step.tsx";
import { secureHint } from "@/lib/secure.context.ts";
import type { SpeechView } from "@/lib/speech.client.ts";
import { cantOf } from "@/lib/speech.here.ts";
import type { ModelsAnswer } from "@/lib/speech.models.client.ts";

// Settings › Voice › Try it: talk and read what was heard, or type a sentence and hear it. A role this computer can't do is left out.

/** There is something to try: listening, speaking or both. */
export const canTry = (view: SpeechView): boolean => !cantOf(view, "listen") || !cantOf(view, "speak");

export function TryStep({ view, write, voices }: { view: SpeechView; write: boolean; /** What it can speak with; undefined = not read yet. */ voices: ModelsAnswer | undefined }) {
  const hint = secureHint("mic");
  if (!canTry(view)) return null;
  return (
    <Step title="Try it" hint="Trying changes nothing.">
      {!cantOf(view, "listen") && (
        <div className="flex flex-col gap-3 px-4 py-4" data-spot="speech-try-listen">
          <TryListen disabled={!write} />
          {hint && <p className="text-sm [overflow-wrap:anywhere] text-muted-foreground">{hint}</p>}
        </div>
      )}
      {!cantOf(view, "speak") && (
        <div className="px-4 py-4" data-spot="speech-try-speak"><TrySpeak voice={voices?.using?.voice ?? null} lang={voices?.lang ?? ""} disabled={!write} /></div>
      )}
    </Step>
  );
}
