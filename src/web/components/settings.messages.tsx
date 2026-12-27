import { useCallback, useEffect, useRef, useState } from "react";
import { Ban, TriangleAlert } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { OffRow } from "@/components/messages.off.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { RemoteOnly } from "@/components/remote.only.tsx";
import { SettingBlock, SettingGroup } from "@/components/settings.generic.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Fold } from "@/components/ui/fold.tsx";
import { isUnpaired } from "@/lib/api.write.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { fmtTime } from "@/lib/format.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import { settingsOff, turnOn, type OffLine } from "@/lib/inbox.thread.view.ts";
import { actionText, AUDIT_PAGE, fetchAudit, loadMessageSettings, saveSettings, type AuditEntry, type MessageSettings, type SettingsPatch } from "@/lib/messages.client.ts";
import type { PeersOverview } from "@/lib/peers.client.ts";
import { isLocalOnly, useDashboardPlace } from "@/lib/remote.only.ts";
import { ENTRIES, sectionOf } from "@/lib/settings.registry.ts";
import { words } from "../../lang/lang.ts";

// Settings › Messages: Stop all, a line for each stored value that is not the default (only the command line sets those), and the audit log.

const SAY = words(
  {
    phone: "Changing message settings works on your computer. This phone can only look.", readOnly: "This dashboard is read-only.",
    emptyTitle: "The audit is empty", emptyLine: "Every review decision and settings change is listed here.",
    actors: { owner: "You", rule: "A rule", system: "The system" }, loadAudit: "load the audit", retry: "Try again", loadingAudit: "Loading the audit…", older: "Show older",
    stopAll: "Stop all", stopped: "Manager messages are stopped.", resume: "Resume", loading: "Loading…", showAudit: "Show the audit log",
    loadSettings: "load the message settings", saveSettings: "save the settings", turnOn: "turn this on",
  },
  {
    phone: "Pengaturan pesan diubah di komputer Anda. Ponsel ini hanya bisa melihat.", readOnly: "Dashboard ini hanya bisa dibaca.",
    emptyTitle: "Audit masih kosong", emptyLine: "Setiap keputusan review dan perubahan pengaturan tercatat di sini.",
    actors: { owner: "Anda", rule: "Aturan", system: "Sistem" }, loadAudit: "memuat audit", retry: "Coba lagi", loadingAudit: "Memuat audit…", older: "Tampilkan yang lebih lama",
    stopAll: "Hentikan semua", stopped: "Pesan antar manager dihentikan.", resume: "Lanjutkan", loading: "Memuat…", showAudit: "Tampilkan log audit",
    loadSettings: "memuat pengaturan pesan", saveSettings: "menyimpan pengaturan", turnOn: "menyalakan ini",
  },
);

export const messagesPhoneHint = (): string => SAY().phone;
export const messagesReadOnlyHint = (): string => SAY().readOnly;

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const when = (at: number) => fmtTime(at);

/** The audit rows: who let which message through or turned it away (ids and reason codes only, never message text). */
export function AuditRows({ entries }: { entries: AuditEntry[] }) {
  const t = SAY();
  const actors: Record<string, string> = t.actors;
  if (!entries.length) return <EmptyState icon={UI_ICON.empty} title={t.emptyTitle} line={t.emptyLine} />;
  return (
    <ul className="flex flex-col gap-1 rounded-lg bg-card text-sm">
      {entries.map((e) => (
        <li key={e.seq} className="flex flex-wrap gap-x-3 gap-y-0.5 px-3 py-2 hover:bg-foreground/[0.04]">
          <span className="text-muted-foreground tabular-nums">{when(e.at)}</span>
          <span>{actors[e.actor] ?? e.actor}</span>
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
      setError(couldnt(SAY().loadAudit, msg(e)));
    }
  }, []);
  useEffect(() => { void load(); }, [load, dataVersion]);

  if (error) return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">
      <TriangleAlert aria-hidden className="size-3.5 shrink-0" />{error}<Button size="sm" variant="outline" onClick={() => void load()}>{SAY().retry}</Button>
    </div>
  );
  if (!entries) return <p role="status" className="text-sm text-muted-foreground">{SAY().loadingAudit}</p>;
  return (
    <div className="flex flex-col gap-3">
      <AuditRows entries={entries} />
      {more && <Button size="sm" variant="outline" className="self-start" onClick={() => void load(entries.at(-1)?.seq)}>{SAY().older}</Button>}
    </div>
  );
}

/** Stop all, or the banner with Resume while everything is stopped. */
function StopAll({ settings, manageHint, busy, onSave }: { settings: MessageSettings; manageHint?: string; busy: boolean; onSave: (p: SettingsPatch) => void }) {
  const off = busy || manageHint !== undefined;
  if (!settings.stopAll) return <Button size="sm" variant="destructive" className="self-start max-sm:min-h-11" disabled={off} onClick={() => onSave({ stopAll: true })}>{SAY().stopAll}</Button>;
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 rounded-md bg-tone-danger-bg px-3 py-2 text-sm text-tone-danger-fg">
      <Ban aria-hidden className="size-3.5 shrink-0" />{SAY().stopped}
      <Button size="sm" variant="outline" className="max-sm:min-h-11" disabled={off} onClick={() => onSave({ stopAll: false })}>{SAY().resume}</Button>
    </div>
  );
}

interface MessagesData { settings: MessageSettings; overview: PeersOverview }

const entry = (id: string) => ENTRIES.find((e) => e.id === id)!;

/** The rows of the section. Every row is there before the data is, so a link to it always has its target. */
export function MessagesSettingsView({ data, manageHint, busy, dataVersion, onSave, onTurnOn }: {
  data: MessagesData | null; manageHint?: string; busy: boolean; dataVersion: number; onSave: (p: SettingsPatch) => void; onTurnOn: (line: OffLine) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const off = data ? settingsOff(data.settings, data.overview) : [];
  return (
    <>
      <SettingGroup>
        <SettingBlock entry={entry("messages-stop")} stack>
          {/* A line leaves once it is turned on, so focus moves to the block that stays first. */}
          <div ref={list} tabIndex={-1} className="flex flex-col gap-3 outline-hidden">
            {data ? <StopAll settings={data.settings} manageHint={manageHint} busy={busy} onSave={onSave} /> : <p role="status" className="text-sm text-muted-foreground">{SAY().loading}</p>}
            {off.map((l) => <OffRow key={l.text} line={l} busy={busy} hint={manageHint} onTurnOn={() => { list.current?.focus(); onTurnOn(l); }} />)}
          </div>
        </SettingBlock>
      </SettingGroup>
      <SettingGroup>
        <SettingBlock entry={entry("messages-audit")} stack>
          <Fold title={SAY().showAudit}className="rounded-md bg-card"><div className="p-3"><AuditTab dataVersion={dataVersion} /></div></Fold>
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
  const manageHint = !write ? messagesReadOnlyHint() : phone ? messagesPhoneHint() : undefined;
  const failed = useCallback((what: string, e: unknown) => {
    if (isLocalOnly(e) || isUnpaired(e)) setRefused(true);
    else setError(couldnt(what, msg(e)));
  }, []);
  const load = useCallback(async () => {
    try {
      setData(await loadMessageSettings());
      setError(null);
    } catch (e) {
      failed(SAY().loadSettings, e);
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
        {error && <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg"><TriangleAlert aria-hidden className="size-3.5 shrink-0" />{error}<Button size="sm" variant="outline" onClick={() => void load()}>{SAY().retry}</Button></div>}
        {manageHint && <p role="status" className="rounded-md bg-foreground/[0.04] px-3 py-2 text-sm text-muted-foreground">{manageHint}</p>}
        <MessagesSettingsView data={data} manageHint={manageHint} busy={busy} dataVersion={dataVersion}
          onSave={(p) => void run(SAY().saveSettings, () => saveSettings(p))} onTurnOn={(l) => void run(SAY().turnOn,() => turnOn(l.device, l.on))} />
      </>}
    </>
  );
}
