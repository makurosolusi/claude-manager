import { useCallback, useEffect, useRef, useState } from "react";
import { EmptyState } from "@/components/empty.state.tsx";
import { DirectSwitch } from "@/components/messages.direct.tsx";
import { PeerSwitches, TalkSwitch } from "@/components/messages.switches.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { RemoteOnly } from "@/components/remote.only.tsx";
import { SettingBlock, SettingGroup } from "@/components/settings.generic.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Fold } from "@/components/ui/fold.tsx";
import { Input } from "@/components/ui/input.tsx";
import { isUnpaired } from "@/lib/api.write.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import { actionText, AUDIT_PAGE, EXPIRY_DAYS_MAX, EXPIRY_DAYS_MIN, fetchAudit, loadMessageSettings, managerChoices, saveSettings, type AuditEntry, type MessageSettings, type SettingsPatch } from "@/lib/messages.client.ts";
import { setPerms, type PeerContact } from "@/lib/peers.client.ts";
import { isLocalOnly, useDashboardPlace } from "@/lib/remote.only.ts";
import { ENTRIES, sectionOf } from "@/lib/settings.registry.ts";

// Settings › Messages: Stop all, how long a request waits, who may message whom, whether messages go straight to the manager, automatic replies per friend and the audit log.

export const MESSAGES_PHONE_HINT = "Changing message settings works on your computer. This phone can only look.";
export const MESSAGES_READ_ONLY_HINT = "This dashboard is read-only.";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const when = (at: number) => new Date(at).toLocaleString();
const ACTOR: Record<string, string> = { owner: "You", rule: "A rule", system: "The system" };

/** The audit rows: who let which message through or turned it away (ids and reason codes only, never message text). */
export function AuditRows({ entries }: { entries: AuditEntry[] }) {
  if (!entries.length) return <EmptyState icon={UI_ICON.empty} title="The audit is empty" line="Every review decision and settings change is listed here." />;
  return (
    <ul className="flex flex-col divide-y rounded-lg border text-sm">
      {entries.map((e) => (
        <li key={e.seq} className="flex flex-wrap gap-x-3 gap-y-0.5 px-3 py-2">
          <span className="text-muted-foreground tabular-nums">{when(e.at)}</span>
          <span>{ACTOR[e.actor] ?? e.actor}</span>
          <span className="font-medium">{actionText(e.action)}</span>
          {e.device && <span className="text-muted-foreground break-all">#{e.device.slice(0, 4)}{e.msg ? `/${e.msg}` : ""}</span>}
          {e.detail && <span className="text-muted-foreground break-all">({e.detail})</span>}
        </li>
      ))}
    </ul>
  );
}

/** The audit: newest first, with "Show older" while a full page came back. */
export function AuditTab({ dataVersion }: { dataVersion: number }) {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async (before?: number) => {
    try {
      const page = (await fetchAudit(before)).entries;
      setEntries((cur) => (before === undefined ? page : [...(cur ?? []), ...page]));
      setMore(page.length >= AUDIT_PAGE);
      setError(null);
    } catch (e) {
      setError(couldnt("load the audit", msg(e)));
    }
  }, []);
  useEffect(() => { void load(); }, [load, dataVersion]);

  if (error) return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">
      {error}<Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button>
    </div>
  );
  if (!entries) return <p role="status" className="text-sm text-muted-foreground">Loading the audit…</p>;
  return (
    <div className="flex flex-col gap-3">
      <AuditRows entries={entries} />
      {more && <Button size="sm" variant="outline" className="self-start" onClick={() => void load(entries.at(-1)?.seq)}>Show older</Button>}
    </div>
  );
}

interface BarProps { settings: MessageSettings; manageHint?: string; busy: boolean; onSave: (p: SettingsPatch) => void }

/** Stop all, or the banner with Resume while everything is stopped. */
function StopAll({ settings, manageHint, busy, onSave }: BarProps) {
  const off = busy || manageHint !== undefined;
  if (!settings.stopAll) return <Button size="sm" variant="destructive" className="self-start max-sm:min-h-11" disabled={off} onClick={() => onSave({ stopAll: true })}>Stop all</Button>;
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 rounded-md border border-tone-danger-border bg-tone-danger-bg px-3 py-2 text-sm text-tone-danger-fg">
      Manager messages are stopped.
      <Button size="sm" variant="outline" className="max-sm:min-h-11" disabled={off} onClick={() => onSave({ stopAll: false })}>Resume</Button>
    </div>
  );
}

/** How many days a request waits for the owner. */
function WaitDays({ settings, manageHint, busy, onSave }: BarProps) {
  const [days, setDays] = useState(String(settings.expiryDays));
  useEffect(() => setDays(String(settings.expiryDays)), [settings.expiryDays]);
  const off = busy || manageHint !== undefined;
  const n = Number(days);
  const valid = Number.isInteger(n) && n >= EXPIRY_DAYS_MIN && n <= EXPIRY_DAYS_MAX;
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <label className="flex items-center gap-2">
        Messages wait
        <Input type="number" min={EXPIRY_DAYS_MIN} max={EXPIRY_DAYS_MAX} value={days} disabled={off} className="w-20 max-sm:min-h-11" aria-invalid={!valid}
          onChange={(e) => setDays(e.target.value)} />
        days
      </label>
      <Button size="sm" variant="outline" className="max-sm:min-h-11" disabled={off || !valid || n === settings.expiryDays} onClick={() => onSave({ expiryDays: n })}>Save</Button>
    </div>
  );
}

type Device = { deviceId: string; name: string; direct?: boolean };

/** The global switch, then one row for each device that differs from it. */
export function DirectSettings({ settings, devices, manageHint, busy, onSave, onDirect }: BarProps & { devices: Device[]; onDirect: (device: string, on: boolean) => void }) {
  const main = useRef<HTMLButtonElement>(null);
  if (settings.direct === undefined) return <p className="text-sm text-muted-foreground">This version cannot change this yet.</p>;
  const differs = devices.filter((d) => d.direct !== undefined && d.direct !== settings.direct);
  return (
    <div className="flex min-w-0 flex-col items-start gap-1">
      <DirectSwitch ref={main} label="Goes straight to the manager" checked={settings.direct} busy={busy} hint={manageHint} onChange={(direct) => onSave({ direct })} />
      {differs.map((d) => (
        // The row leaves the list once it matches, so focus moves to the switch above first.
        <DirectSwitch key={d.deviceId} label={`${d.name}: goes straight to the manager`} checked={d.direct!} busy={busy} hint={manageHint}
          onChange={(on) => { main.current?.focus(); onDirect(d.deviceId, on); }} />
      ))}
    </div>
  );
}

/** Each accepted friend with its automatic-reply switch (stored as `perms.call`). */
export function AutoReplies({ friends, manageHint, busy, onReply }: { friends: PeerContact[]; manageHint?: string; busy: boolean; onReply: (device: string, on: boolean) => void }) {
  if (!friends.length) return <p className="text-sm text-muted-foreground">No friends linked yet.</p>;
  return (
    <ul className="flex flex-col" title={manageHint}>
      {friends.map((f) => (
        <li key={f.deviceId}>
          <label className="flex min-h-11 min-w-0 items-center gap-3 text-sm sm:min-h-9">
            <input type="checkbox" className="size-4 shrink-0 rounded" checked={f.perms.call} disabled={busy || manageHint !== undefined} onChange={(e) => onReply(f.deviceId, e.target.checked)} />
            <span className="min-w-0 break-all">Reply to {f.name} automatically</span>
          </label>
        </li>
      ))}
    </ul>
  );
}

export interface MessagesData {
  settings: MessageSettings;
  managers: { handle: string; label: string }[];
  devices: Device[];
  friends: PeerContact[];
}

const entry = (id: string) => ENTRIES.find((e) => e.id === id)!;

/** The rows of the section. Every row is there before the data is, so a link to it always has its target. */
export function MessagesSettingsView({ data, manageHint, busy, dataVersion, onSave, onReply, onDirect }: {
  data: MessagesData | null; manageHint?: string; busy: boolean; dataVersion: number; onSave: (p: SettingsPatch) => void; onReply: (device: string, on: boolean) => void;
  onDirect: (device: string, on: boolean) => void;
}) {
  const loading = <p role="status" className="text-sm text-muted-foreground">Loading…</p>;
  const bar = data && { settings: data.settings, manageHint, busy, onSave };
  return (
    <>
      <SettingGroup>
        <SettingBlock entry={entry("messages-direct")} stack>{data && bar ? <DirectSettings {...bar} devices={data.devices} onDirect={onDirect} /> : loading}</SettingBlock>
        <SettingBlock entry={entry("messages-stop")} stack>{bar ? <StopAll {...bar} /> : loading}</SettingBlock>
        <SettingBlock entry={entry("messages-wait")} stack>{bar ? <WaitDays {...bar} /> : loading}</SettingBlock>
        <SettingBlock entry={entry("messages-replies")} stack>
          {data ? <Fold title="Show friends" className="rounded-md border"><div className="px-3 py-1"><AutoReplies friends={data.friends} manageHint={manageHint} busy={busy} onReply={onReply} /></div></Fold> : loading}
        </SettingBlock>
      </SettingGroup>
      <SettingGroup title="Who may message whom">
        <SettingBlock entry={entry("messages-talk")} stack>{bar ? <TalkSwitch {...bar} /> : loading}</SettingBlock>
        <SettingBlock entry={entry("messages-switches")} stack>{data && bar ? <PeerSwitches {...bar} devices={data.devices} managers={data.managers} /> : loading}</SettingBlock>
      </SettingGroup>
      <SettingGroup>
        <SettingBlock entry={entry("messages-audit")} stack>
          <Fold title="Show the audit log" className="rounded-md border"><div className="p-3"><AuditTab dataVersion={dataVersion} /></div></Fold>
        </SettingBlock>
      </SettingGroup>
    </>
  );
}

/** The Settings section: saves each change at once. */
export function MessagesSettings({ write, dataVersion }: { write: boolean; dataVersion: number }) {
  const [data, setData] = useState<MessagesData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const place = useDashboardPlace();
  const phone = place.local === false && !place.tunnel;
  const manageHint = !write ? MESSAGES_READ_ONLY_HINT : phone ? MESSAGES_PHONE_HINT : undefined;
  const failed = useCallback((what: string, e: unknown) => {
    if (isLocalOnly(e) || isUnpaired(e)) setRefused(true);
    else setError(couldnt(what, msg(e)));
  }, []);
  const load = useCallback(async () => {
    try {
      const r = await loadMessageSettings();
      const active = r.overview.contacts.filter((c) => !c.blocked && c.state === "active");
      setData({ settings: r.settings, managers: managerChoices(r.overview), devices: active.map((c) => ({ deviceId: c.deviceId, name: c.name, direct: c.direct })), friends: active.filter((c) => c.trust !== "mine") });
      setError(null);
    } catch (e) {
      failed("load the message settings", e);
    }
  }, [failed]);
  useEffect(() => { void load(); }, [load, dataVersion]);
  const run = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      await load();
    } catch (e) {
      failed(what, e);
    } finally {
      setBusy(false);
    }
  };
  const s = sectionOf("messages");
  return (
    <>
      <PageHeader title={s.label} description={s.description} />
      {refused ? <RemoteOnly what="Messages" /> : <>
        {error && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">{error}<Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button></div>}
        {manageHint && <p role="status" className="rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">{manageHint}</p>}
        <MessagesSettingsView data={data} manageHint={manageHint} busy={busy} dataVersion={dataVersion}
          onSave={(p) => void run("save the settings", () => saveSettings(p))} onReply={(device, on) => void run("change automatic replies", () => setPerms(device, { call: on }))}
          onDirect={(device, on) => void run("change where their messages go", () => setPerms(device, { direct: on }))} />
      </>}
    </>
  );
}
