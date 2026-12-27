import { Ban, Check, CircleSlash, MessageSquare, TriangleAlert } from "lucide-react";
import { LineMark } from "@/components/settings.mark.tsx";
import { SettingBlock, SettingGroup } from "@/components/settings.generic.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Switch } from "@/components/ui/switch.tsx";
import { askPermission, BLOCKED_LINE, INSECURE_LINE, setPrefs, UNSUPPORTED_LINE, usePermission, usePrefs, type MessagePrefs, type Permission } from "@/lib/peer.system.ts";
import { ENTRIES } from "@/lib/settings.registry.ts";
import { words } from "../../lang/lang.ts";

// Settings › Notifications › Messages: how a message from another device is told, in this browser. The sounds are under Sounds.

const SAY = words(
  { title: "Messages", state: { On: "On", Off: "Off", Blocked: "Blocked", "Not available": "Not available" }, turnOn: "Turn on", turnOff: "Turn off" },
  { title: "Pesan", state: { On: "Nyala", Off: "Mati", Blocked: "Diblokir", "Not available": "Tidak tersedia" }, turnOn: "Nyalakan", turnOff: "Matikan" },
);

const entry = (id: string) => ENTRIES.find((e) => e.id === id)!;
const WHY: Partial<Record<Permission, string>> = { blocked: BLOCKED_LINE, insecure: INSECURE_LINE, unsupported: UNSUPPORTED_LINE };

/** The state the system notification is really in; a value of the code, shown through `state` in the table. */
export const systemState = (permission: Permission, wanted: boolean): "On" | "Off" | "Blocked" | "Not available" =>
  permission === "blocked" ? "Blocked" : permission === "insecure" || permission === "unsupported" ? "Not available" : permission === "granted" && wanted ? "On" : "Off";


export function MessageNotifyView({ prefs, permission, onChange, onAsk }: { prefs: MessagePrefs; permission: Permission; onChange: (patch: Partial<MessagePrefs>) => void; onAsk: () => void }) {
  const why = WHY[permission];
  const t = SAY();
  return (
    <SettingGroup title={t.title} icon={MessageSquare}>
      <SettingBlock entry={entry("message-popup")}><Switch showState label={entry("message-popup").label} checked={prefs.popup} onCheckedChange={(popup) => onChange({ popup })} /></SettingBlock>
      <SettingBlock entry={entry("message-system")} note={why && <span className="text-xs text-tone-warning-fg"><LineMark icon={TriangleAlert} small />{why}</span>}>
        <span className="flex flex-wrap items-center justify-end gap-2 text-sm text-muted-foreground">
          <span role="status"><LineMark icon={permission === "granted" && prefs.system ? Check : permission === "blocked" ? Ban : CircleSlash} />{t.state[systemState(permission, prefs.system)]}</span>
          {permission === "ask" && <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" onClick={() => { onChange({ system: true }); onAsk(); }}>{t.turnOn}</Button>}
          {permission === "granted" && <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" onClick={() => onChange({ system: !prefs.system })}>{prefs.system ? t.turnOff : t.turnOn}</Button>}
        </span>
      </SettingBlock>
      <SettingBlock entry={entry("message-text")}><Switch showState label={entry("message-text").label} checked={prefs.text} onCheckedChange={(text) => onChange({ text })} /></SettingBlock>
    </SettingGroup>
  );
}

export function MessageNotifySettings() {
  return <MessageNotifyView prefs={usePrefs()} permission={usePermission()} onChange={setPrefs} onAsk={() => void askPermission()} />;
}
