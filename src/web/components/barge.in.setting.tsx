import { useState } from "react";
import { Hand } from "lucide-react";
import { SettingBlock, SettingGroup } from "@/components/settings.generic.tsx";
import { Switch } from "@/components/ui/switch.tsx";
import { words } from "../../lang/lang.ts";
import { BARGE_KEY, bargeInOf, saveBargeIn } from "@/lib/conversation.bargein.ts";
import { ENTRIES } from "@/lib/settings.registry.ts";
import { putSetting, type ConfigView } from "@/lib/settings.client.ts";

// Settings › Voice › Interrupt by talking (speech.bargeIn, T-877): in conversation mode, talking over a spoken reply stops it and listens.

const entry = ENTRIES.find((e) => e.id === "voice-bargein")!;

const SAY = words({ failed: (why: string) => `Couldn't save. ${why}` }, { failed: (why) => `Gagal disimpan. ${why}` });

/** The switch; on unless saved off. `view` is the loaded config (its etag guards the write); the switch keeps its own value after one. */
export function BargeInSetting({ view, disabled }: { view: ConfigView | undefined; disabled: boolean }) {
  const [mine, setMine] = useState<{ on: boolean; etag: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const on = mine ? mine.on : bargeInOf(view?.settings ?? []);
  const etag = mine?.etag ?? view?.etag;
  const toggle = (next: boolean) => {
    if (!etag) return;
    setError(null);
    setBusy(true);
    putSetting(BARGE_KEY, { value: next }, etag).then(
      (v) => { const saved = bargeInOf(v.settings); saveBargeIn(saved); setMine({ on: saved, etag: v.etag }); },
      (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
    ).finally(() => setBusy(false));
  };
  return (
    <SettingGroup title={entry.label} icon={Hand}>
      <SettingBlock entry={entry}>
        <Switch label={entry.label} checked={on} disabled={disabled || !etag} busy={busy} showState onCheckedChange={toggle} />
      </SettingBlock>
      {error && <p role="alert" className="px-4 pb-3 text-sm text-tone-danger-fg">{SAY().failed(error)}</p>}
    </SettingGroup>
  );
}
