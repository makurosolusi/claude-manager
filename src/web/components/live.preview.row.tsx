import { useState } from "react";
import { Switch } from "@/components/claude.ui.tsx";
import { resetLiveOptions } from "@/lib/live.options.ts";
import { putSetting, type ConfigView } from "@/lib/settings.client.ts";

// Settings › Voice › Listening: "Show words while I speak" (speech.livePreview), the chat box's live words.

export const LIVE_KEY = "speech.livePreview";
export const LIVE_LABEL = "Show words while I speak";
export const LIVE_NOTE = "Uses your browser's built-in speech recognition for the live preview. Where that is missing or hears nothing (some Chromium browsers, Firefox), the chat mic sends the audio so far to your listening provider every 2 seconds instead: a small extra cost. The final text always comes from your listening provider.";

/** The switch row. `view` is the loaded config (its etag is the write's guard); the row keeps its own value after a write. */
export function LivePreviewRow({ view, disabled }: { view: ConfigView | undefined; disabled: boolean }) {
  const saved = view?.settings.find((r) => r.key === LIVE_KEY)?.value;
  const [mine, setMine] = useState<{ on: boolean; etag: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const on = mine ? mine.on : saved !== false;
  const etag = mine?.etag ?? view?.etag;
  const toggle = () => {
    if (!etag) return;
    setError(null);
    putSetting(LIVE_KEY, { value: !on }, etag).then(
      (v) => { resetLiveOptions(); setMine({ on: v.settings.find((r) => r.key === LIVE_KEY)?.value !== false, etag: v.etag }); },
      (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
    );
  };
  return (
    <div className="flex flex-col gap-1 px-4 py-3" data-spot="speech-live">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-medium text-foreground">{LIVE_LABEL}</span>
        <span className="flex items-center gap-2 text-sm text-muted-foreground">
          <Switch on={on} label={LIVE_LABEL} busy={disabled || !etag} onToggle={toggle} />
          {on ? "On" : "Off"}
        </span>
      </div>
      <p className="text-xs text-muted-foreground">{LIVE_NOTE}</p>
      {error && <p role="alert" className="text-sm text-tone-danger-fg">Couldn't save. {error}</p>}
    </div>
  );
}
