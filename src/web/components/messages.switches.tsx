import { useState } from "react";
import { Fold } from "@/components/ui/fold.tsx";
import { Input } from "@/components/ui/input.tsx";
import type { MessageSettings, SettingsPatch } from "@/lib/messages.client.ts";

export const SWITCHES_EXPLAIN = "Turn a device or a manager off and managers stop sending to it and are no longer woken by it. Messages already in a thread stay readable. You can always post yourself.";
const ROW = "flex min-h-11 items-center gap-3 text-sm sm:min-h-9";

export interface SwitchDevice { deviceId: string; name: string }
export interface SwitchManager { handle: string; label: string }

/** One manager-talk switch; off (with the reason as tooltip) while `disabled`. */
function Switch({ label, checked, disabled, hint, onChange }: { label: string; checked: boolean; disabled: boolean; hint?: string; onChange: (on: boolean) => void }) {
  return (
    <label className={ROW} title={hint}>
      <input type="checkbox" className="size-4 shrink-0 rounded" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="break-all">{label}</span>
    </label>
  );
}

/** With more switches than this, a search field filters the devices and managers. */
export const SWITCH_SEARCH_FROM = 8;

interface SwitchProps { settings: MessageSettings; manageHint?: string; busy: boolean; onSave: (p: SettingsPatch) => void }
type PeerSwitchProps = SwitchProps & { devices: SwitchDevice[]; managers: SwitchManager[] };

/** The global switch: managers may message other managers. */
export function TalkSwitch({ settings, manageHint, busy, onSave }: SwitchProps) {
  return (
    <div className="flex flex-col gap-1">
      <Switch label="Managers may message other managers" checked={settings.talk} disabled={busy || manageHint !== undefined} hint={manageHint} onChange={(talk) => onSave({ talk })} />
      <p className="text-xs text-muted-foreground">{SWITCHES_EXPLAIN}</p>
    </div>
  );
}

/**
 * One switch per device and per manager, each list folded, with a search when there are many.
 * Names come from other devices: plain text only.
 */
export function PeerSwitches({ settings, devices, managers, manageHint, busy, onSave }: PeerSwitchProps) {
  const [query, setQuery] = useState("");
  const disabled = busy || manageHint !== undefined;
  const devicesOff = settings.devicesOff ?? [];
  const match = (label: string) => label.toLowerCase().includes(query.trim().toLowerCase());
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {devices.length + managers.length > SWITCH_SEARCH_FROM && (
        <Input type="search" aria-label="Search devices and managers" placeholder="Search devices and managers" value={query} onChange={(e) => setQuery(e.target.value)} className="max-sm:min-h-11" />
      )}
      {devices.length > 0 && (
        <Fold title={`Devices (${devices.length})`} className="rounded-md border">
          {devices.filter((d) => match(d.name)).map((d) => (
            <div key={d.deviceId} className="px-4">
              <Switch label={`Managers may talk with ${d.name}`} checked={!devicesOff.includes(d.deviceId)} disabled={disabled} hint={manageHint}
                onChange={(talk) => onSave({ talk, device: d.deviceId })} />
            </div>
          ))}
        </Fold>
      )}
      {managers.length > 0 && (
        <Fold title={`Managers (${managers.length})`} className="rounded-md border">
          {managers.filter((m) => match(m.label)).map((m) => (
            <div key={m.handle} className="px-4">
              <Switch label={`${m.label} may message managers`} checked={!settings.managersOff.includes(m.handle)} disabled={disabled} hint={manageHint}
                onChange={(talk) => onSave({ talk, manager: m.handle })} />
            </div>
          ))}
        </Fold>
      )}
    </div>
  );
}

/** All the switches in one card, for the Messages page. */
export function MessageSwitches(props: PeerSwitchProps) {
  return (
    <section aria-label="Message switches" className="flex flex-col gap-3 rounded-lg border p-3 text-sm" title={props.manageHint}>
      <TalkSwitch {...props} />
      <PeerSwitches {...props} />
    </section>
  );
}
