import { useId, useState } from "react";
import { LogOut } from "lucide-react";
import { SettingBlock, SettingGroup } from "@/components/settings.generic.tsx";
import { endOnLeaveOf, LEAVE_KEY, resetEndOnLeave } from "@/lib/conversation.leave.ts";
import { ENTRIES } from "@/lib/settings.registry.ts";
import { putSetting, type ConfigView } from "@/lib/settings.client.ts";

// Settings › Voice › End conversation when I leave the tab (speech.endOnLeave, T-913): off keeps a conversation talking in a hidden tab.

const entry = ENTRIES.find((e) => e.id === "voice-leave")!;

/** The switch; off unless saved on. `view` is the loaded config (its etag guards the write); the switch keeps its own value after one. */
export function LeaveTabSetting({ view, disabled }: { view: ConfigView | undefined; disabled: boolean }) {
  const name = useId();
  const [mine, setMine] = useState<{ on: boolean; etag: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const on = mine ? mine.on : endOnLeaveOf(view?.settings ?? []);
  const etag = mine?.etag ?? view?.etag;
  const toggle = (next: boolean) => {
    if (!etag) return;
    setError(null);
    putSetting(LEAVE_KEY, { value: next }, etag).then(
      (v) => { resetEndOnLeave(); setMine({ on: endOnLeaveOf(v.settings), etag: v.etag }); },
      (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
    );
  };
  return (
    <SettingGroup title={entry.label} icon={LogOut}>
      <SettingBlock entry={entry}>
        <input id={name} type="checkbox" role="switch" aria-label={entry.label} className="size-4 max-sm:size-6" checked={on} disabled={disabled || !etag}
          onChange={(e) => toggle(e.target.checked)} />
      </SettingBlock>
      {error && <p role="alert" className="px-4 pb-3 text-sm text-tone-danger-fg">Couldn't save. {error}</p>}
    </SettingGroup>
  );
}
