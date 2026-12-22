import { useState } from "react";
import { LiveWordsRow } from "@/components/live.preview.row.tsx";
import { OrderEditor, OrderMode } from "@/components/speech.order.tsx";
import { ListenRow } from "@/components/speech.role.tsx";
import { SpeakRow } from "@/components/speech.speak.tsx";
import { TextRow } from "@/components/voice.settings.tsx";
import { Step, UseRow } from "@/components/voice.step.tsx";
import type { ConfigView } from "@/lib/settings.client.ts";
import { orderLine, putSpeechAuto, putSpeechOrder, speechError, type SpeechView } from "@/lib/speech.client.ts";
import { langName, useProviderModels, type ChoiceBody } from "@/lib/speech.models.client.ts";

// Settings › Voice › step 3 Use: who listens, who speaks, who takes over, the live words and the spoken language. One plain
// line each; a click opens the choices.

/** Who takes over when the first one fails, on one line. */
export function fallbackLine(view: SpeechView): string {
  const { listen, speak } = orderLine(view);
  return listen === speak ? listen : `Listening: ${listen}. Speaking: ${speak}.`;
}

/** Automatic or your own order, with a failed write under it. */
function FallbackRow({ view, write, onView }: { view: SpeechView; write: boolean; onView: (v: SpeechView) => void }) {
  const [error, setError] = useState<string | null>(null);
  const save = (p: Promise<SpeechView>) => { setError(null); p.then(onView, (e: unknown) => setError(speechError(e))); };
  const onOrder = (role: Parameters<typeof putSpeechOrder>[0], ids: Parameters<typeof putSpeechOrder>[1]) => save(putSpeechOrder(role, ids));
  return (
    <UseRow title="If one fails" line={fallbackLine(view)}>
      <OrderMode view={view} disabled={!write} onAuto={(auto) => save(putSpeechAuto(auto))} onOrder={onOrder} />
      {!view.auto && <OrderEditor view={view} disabled={!write} onOrder={onOrder} />}
      {error && <p role="alert" className="px-4 py-3 text-sm text-tone-danger-fg">Couldn't save it: {error}</p>}
    </UseRow>
  );
}

export function UseStep({ view, write, tick, now, config, lang, onChoice, onView, onReload, onLang }: {
  view: SpeechView; write: boolean; tick: number; now: number; config: ConfigView | undefined;
  /** The spoken language: null = the managers' own, undefined = not read yet. */ lang: string | null | undefined;
  onChoice: (body: ChoiceBody) => Promise<void>; onView: (v: SpeechView) => void; onReload: () => void; onLang: (lang: string | null) => void;
}) {
  const own = useProviderModels("server", "live", tick);
  return (
    <Step n={3} title="Use it" hint="What your conversations run on. Automatic is a good start.">
      <ListenRow view={view} write={write} tick={tick} now={now} onChoice={onChoice} />
      <SpeakRow view={view} write={write} tick={tick} now={now} onChoice={onChoice} />
      <FallbackRow view={view} write={write} onView={onView} />
      <LiveWordsRow config={config} view={view} disabled={!write} onSaved={onReload} own={own} />
      <UseRow title="Spoken language" spot="voice-lang" line={lang ? langName(lang) : lang === null ? "The language your managers write in" : "Loading…"}>
        {lang !== undefined && <TextRow label="Language code" hint="Such as id, en or ja. Empty follows the language managers write to you in." value={lang ?? ""} placeholder="Same as managers" disabled={!write} onSave={(v) => onLang(v.trim() || null)} />}
      </UseRow>
    </Step>
  );
}
