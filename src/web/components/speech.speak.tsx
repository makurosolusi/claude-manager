import { useState } from "react";
import { VoiceCardView } from "@/components/speech.voice.card.tsx";
import { Button } from "@/components/ui/button.tsx";
import { speechError } from "@/lib/speech.client.ts";
import { voiceCards, type VoiceCard } from "@/lib/speech.gallery.ts";
import type { ModelsState } from "@/lib/speech.models.client.ts";
import { usePreview } from "@/lib/speech.preview.play.ts";

// Settings › Voice › Your voice: this computer's voices, each to hear and to use. Plays only from a click on a card.

export function VoiceCards({ voices, write, onVoice, onRetry }: {
  voices: ModelsState; write: boolean; /** Saves the voice; resolves once it is saved. */ onVoice: (voice: string) => Promise<void>; onRetry: () => void;
}) {
  const preview = usePreview();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const use = (c: VoiceCard) => {
    setBusy(true); setError(null);
    onVoice(c.voice).catch((e: unknown) => setError(`Couldn't save the voice: ${speechError(e)}`)).finally(() => setBusy(false));
  };
  return (
    <div className="flex flex-col gap-3 px-4 py-4" data-spot="speech-voice">
      {voices.data ? (
        <ul aria-label="Voices" className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,16rem),1fr))] gap-2">
          {voiceCards(voices.data).map((c) => <VoiceCardView key={c.key} card={c} preview={preview} write={write} busy={busy} onUse={use} />)}
        </ul>
      ) : voices.error ? (
        <p role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">Couldn't get the voices.
          <Button type="button" variant="outline" size="sm" className="max-sm:min-h-11 text-foreground" onClick={onRetry}>Try again</Button></p>
      ) : <p role="status" className="text-sm text-muted-foreground">Getting the voices…</p>}
      {error && <p role="alert" className="break-words text-sm text-tone-danger-fg">{error}</p>}
    </div>
  );
}
