import { SettingBlock, SettingGroup } from "@/components/settings.generic.tsx";
import { Button } from "@/components/ui/button.tsx";
import { askPermission, BLOCKED_LINE, INSECURE_LINE, setPrefs, UNSUPPORTED_LINE, usePermission, usePrefs, type MessagePrefs, type Permission } from "@/lib/peer.system.ts";
import { ENTRIES } from "@/lib/settings.registry.ts";

// Settings › Notifications › Messages: how a message from another device is told, in this browser. The sounds are under Sounds.

const entry = (id: string) => ENTRIES.find((e) => e.id === id)!;
const WHY: Partial<Record<Permission, string>> = { blocked: BLOCKED_LINE, insecure: INSECURE_LINE, unsupported: UNSUPPORTED_LINE };

/** The state the system notification is really in. */
export const systemState = (permission: Permission, wanted: boolean): "On" | "Off" | "Blocked" | "Not available" =>
  permission === "blocked" ? "Blocked" : permission === "insecure" || permission === "unsupported" ? "Not available" : permission === "granted" && wanted ? "On" : "Off";

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-muted-foreground sm:min-h-8">
      <input type="checkbox" className="size-4 rounded" aria-label={label} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {checked ? "On" : "Off"}
    </label>
  );
}

export function MessageNotifyView({ prefs, permission, onChange, onAsk }: { prefs: MessagePrefs; permission: Permission; onChange: (patch: Partial<MessagePrefs>) => void; onAsk: () => void }) {
  const why = WHY[permission];
  return (
    <SettingGroup title="Messages">
      <SettingBlock entry={entry("message-popup")}><Check label="Message pop-up" checked={prefs.popup} onChange={(popup) => onChange({ popup })} /></SettingBlock>
      <SettingBlock entry={entry("message-system")} note={why && <span className="text-xs text-tone-warning-fg">{why}</span>}>
        <span className="flex flex-wrap items-center justify-end gap-2 text-sm text-muted-foreground">
          <span role="status">{systemState(permission, prefs.system)}</span>
          {permission === "ask" && <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" onClick={() => { onChange({ system: true }); onAsk(); }}>Turn on</Button>}
          {permission === "granted" && <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" onClick={() => onChange({ system: !prefs.system })}>{prefs.system ? "Turn off" : "Turn on"}</Button>}
        </span>
      </SettingBlock>
      <SettingBlock entry={entry("message-text")}><Check label="Show message text" checked={prefs.text} onChange={(text) => onChange({ text })} /></SettingBlock>
    </SettingGroup>
  );
}

export function MessageNotifySettings() {
  return <MessageNotifyView prefs={usePrefs()} permission={usePermission()} onChange={setPrefs} onAsk={() => void askPermission()} />;
}
