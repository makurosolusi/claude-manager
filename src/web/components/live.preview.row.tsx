import { useState } from "react";
import { Switch } from "@/components/ui/switch.tsx";
import { resetLiveOptions } from "@/lib/live.options.ts";
import { resetLiveWords } from "@/lib/live.words.ts";
import { putSetting, type ConfigView } from "@/lib/settings.client.ts";

// Settings › Voice › Your voice: whether the chat box shows the owner's words while he speaks (speech.livePreview).

const LIVE_KEY = "speech.livePreview";
const LABEL = "Show words while I speak";
/** On unless saved off. */
export const liveWordsShown = (view: ConfigView | undefined): boolean => view?.settings.find((r) => r.key === LIVE_KEY)?.value !== false;

/** `config` is the newest config the page has (its etag guards the write); the write's answer goes back to the page. */
export function LiveWordsRow({ config, disabled, onConfig }: { config: ConfigView | undefined; disabled: boolean; onConfig: (c: ConfigView) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = (on: boolean) => {
    if (!config) return;
    setBusy(true); setError(null);
    putSetting(LIVE_KEY, { value: on }, config.etag).then(
      (c) => { resetLiveOptions(); resetLiveWords(); onConfig(c); },
      (e: unknown) => setError(`Couldn't save. ${e instanceof Error ? e.message : String(e)}`),
    ).finally(() => setBusy(false));
  };
  return (
    <div className="flex min-h-14 items-center gap-3 px-4 py-2.5" data-spot="speech-live">
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium text-foreground">{LABEL}</span>
        <span className="text-sm text-muted-foreground">Off: the text comes when you stop.</span>
        {error && <span role="alert" className="text-sm [overflow-wrap:anywhere] text-tone-danger-fg">{error}</span>}
      </span>
      <Switch label={LABEL} checked={liveWordsShown(config)} disabled={disabled || !config} busy={busy} showState onCheckedChange={toggle} />
    </div>
  );
}
