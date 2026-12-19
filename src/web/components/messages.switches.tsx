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

/**
 * The Settings switches of the Messages page: managers may message other managers (global), and per device and per manager.
 * Names come from other devices: plain text only. `manageHint` is set on a phone: every switch is off and says why.
 */
export function MessageSwitches({ settings, devices, managers, manageHint, busy, onSave }: {
  settings: MessageSettings; devices: SwitchDevice[]; managers: SwitchManager[]; manageHint?: string; busy: boolean; onSave: (p: SettingsPatch) => void;
}) {
  const disabled = busy || manageHint !== undefined;
  const devicesOff = settings.devicesOff ?? [];
  return (
    <section aria-label="Message switches" className="flex flex-col gap-3 rounded-lg border p-3 text-sm" title={manageHint}>
      <Switch label="Managers may message other managers" checked={settings.talk} disabled={disabled} hint={manageHint} onChange={(talk) => onSave({ talk })} />
      <p className="text-xs text-muted-foreground">{SWITCHES_EXPLAIN}</p>
      {devices.length > 0 && (
        <fieldset className="flex flex-col">
          <legend className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Devices</legend>
          {devices.map((d) => (
            <Switch key={d.deviceId} label={`Managers may talk with ${d.name}`} checked={!devicesOff.includes(d.deviceId)} disabled={disabled} hint={manageHint}
              onChange={(talk) => onSave({ talk, device: d.deviceId })} />
          ))}
        </fieldset>
      )}
      {managers.length > 0 && (
        <fieldset className="flex flex-col">
          <legend className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Managers</legend>
          {managers.map((m) => (
            <Switch key={m.handle} label={`${m.label} may message managers`} checked={!settings.managersOff.includes(m.handle)} disabled={disabled} hint={manageHint}
              onChange={(talk) => onSave({ talk, manager: m.handle })} />
          ))}
        </fieldset>
      )}
    </section>
  );
}
