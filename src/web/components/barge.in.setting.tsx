import { useId, useState } from "react";
import { SettingBlock, SettingGroup } from "@/components/settings.generic.tsx";
import { BARGE_KEY, bargeInOf, resetBargeIn } from "@/lib/conversation.bargein.ts";
import { ENTRIES } from "@/lib/settings.registry.ts";
import { putSetting, type ConfigView } from "@/lib/settings.client.ts";

// Settings › Voice › Interrupt by talking (speech.bargeIn, T-877): in conversation mode, talking over a spoken reply stops it and listens.

const entry = ENTRIES.find((e) => e.id === "voice-bargein")!;

/** The switch; on unless saved off. `view` is the loaded config (its etag guards the write); the switch keeps its own value after one. */
export function BargeInSetting({ view, disabled }: { view: ConfigView | undefined; disabled: boolean }) {
  const name = useId();
  const [mine, setMine] = useState<{ on: boolean; etag: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const on = mine ? mine.on : bargeInOf(view?.settings ?? []);
  const etag = mine?.etag ?? view?.etag;
  const toggle = (next: boolean) => {
    if (!etag) return;
    setError(null);
    putSetting(BARGE_KEY, { value: next }, etag).then(
      (v) => { resetBargeIn(); setMine({ on: bargeInOf(v.settings), etag: v.etag }); },
      (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
    );
  };
  return (
    <SettingGroup title={entry.label}>
      <SettingBlock entry={entry}>
        <input id={name} type="checkbox" role="switch" aria-label={entry.label} className="size-4 max-sm:size-6" checked={on} disabled={disabled || !etag}
          onChange={(e) => toggle(e.target.checked)} />
      </SettingBlock>
      {error && <p role="alert" className="px-4 pb-3 text-sm text-tone-danger-fg">Couldn't save. {error}</p>}
    </SettingGroup>
  );
}
