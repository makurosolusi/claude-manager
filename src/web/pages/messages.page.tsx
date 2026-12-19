import { useCallback, useEffect, useState } from "react";
import { MessagesSearch } from "@/components/messages.search.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { RemoteOnly } from "@/components/remote.only.tsx";
import { MessageSwitches } from "@/components/messages.switches.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Tabs } from "@/components/ui/tabs.tsx";
import { isUnpaired } from "@/lib/api.write.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { actOn, EXPIRY_DAYS_MAX, EXPIRY_DAYS_MIN, loadReview, managerChoices, saveSettings, senderLabel, type MessageSettings, type ReviewAction, type ReviewRow, type SettingsPatch } from "@/lib/messages.client.ts";
import { muteTarget, PHONE_MANAGE_HINT, type MuteFor } from "@/lib/peers.client.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { isLocalOnly, useDashboardPlace } from "@/lib/remote.only.ts";
import { AuditTab } from "./messages.audit.tsx";
import { ReviewList } from "./messages.review.tsx";

/** The queue is read again this often while the tab is visible (friends' messages arrive without a click). */
export const MESSAGES_POLL_MS = 15_000;
const DESCRIPTION = "Messages from friends' devices wait here until you let them through.";
const PHONE_HINT = "Reviewing messages works on your computer. This phone can only look.";
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isPhoneRefusal = (e: unknown): boolean => (e as { code?: unknown } | null)?.code === "phone_not_allowed";
const DONE: Record<ReviewAction, string> = { forward: "Let through", redirect: "Redirected", reject: "Rejected", "reject-block": "Rejected and blocked" };

type Tab = "review" | "audit";
interface Data { rows: ReviewRow[]; settings: MessageSettings; managers: { handle: string; label: string }[]; devices: { deviceId: string; name: string }[] }

/** Stop all and the days a message waits (the talk switches are MessageSwitches). On a phone they show but are off. */
export function SettingsBar({ settings, manageHint, busy, onSave }: { settings: MessageSettings; manageHint?: string; busy: boolean; onSave: (p: SettingsPatch) => void }) {
  const [days, setDays] = useState(String(settings.expiryDays));
  useEffect(() => setDays(String(settings.expiryDays)), [settings.expiryDays]);
  const off = busy || manageHint !== undefined;
  const n = Number(days);
  const valid = Number.isInteger(n) && n >= EXPIRY_DAYS_MIN && n <= EXPIRY_DAYS_MAX;
  return (
    <section aria-label="Message settings" className="flex flex-col gap-3 rounded-lg border p-3 text-sm" title={manageHint}>
      {settings.stopAll && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-md border border-tone-danger-border bg-tone-danger-bg px-3 py-2 text-tone-danger-fg">
          Manager messages are stopped.
          <Button size="sm" variant="outline" disabled={off} onClick={() => onSave({ stopAll: false })}>Resume</Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="flex items-center gap-2">
          Messages wait
          <Input type="number" min={EXPIRY_DAYS_MIN} max={EXPIRY_DAYS_MAX} value={days} disabled={off} className="w-20" aria-invalid={!valid}
            onChange={(e) => setDays(e.target.value)} />
          days
        </label>
        <Button size="sm" variant="outline" disabled={off || !valid || n === settings.expiryDays} onClick={() => onSave({ expiryDays: n })}>Save</Button>
        {!settings.stopAll && <Button size="sm" variant="destructive" className="sm:ml-auto" disabled={off} onClick={() => onSave({ stopAll: true })}>Stop all</Button>}
      </div>
    </section>
  );
}

/** `#/messages`: the review queue of friends' messages, the message settings and the audit. */
export function MessagesPage({ dataVersion }: { dataVersion: number }) {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("review");
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const place = useDashboardPlace();
  // A paired phone reads; the server refuses its writes (MANAGE_VERBS), so the actions are off with a hint.
  const phone = place.local === false && !place.tunnel;
  const manageHint = phone ? PHONE_HINT : undefined;

  const failed = useCallback((what: string, e: unknown) => {
    if (isLocalOnly(e) || isUnpaired(e)) setRefused(true);
    else if (isPhoneRefusal(e)) setNote(PHONE_MANAGE_HINT);
    else setError(couldnt(what, msg(e)));
  }, []);
  const load = useCallback(async () => {
    try {
      const r = await loadReview();
      setData({ rows: r.rows, settings: r.settings, managers: managerChoices(r.overview),
        devices: r.overview.contacts.filter((c) => !c.blocked && c.state === "active").map((c) => ({ deviceId: c.deviceId, name: c.name })) });
      setError(null);
    } catch (e) {
      failed("load messages", e);
    }
  }, [failed]);
  useEffect(() => { void load(); }, [load, dataVersion]);
  useEffect(() => startVisiblePoll(load, MESSAGES_POLL_MS), [load]);

  const run = async (what: string, fn: () => Promise<string | null>) => {
    setBusy(true);
    try {
      setNote(await fn());
      await load();
    } catch (e) {
      failed(what, e);
    } finally {
      setBusy(false);
    }
  };
  const act = (action: ReviewAction, row: ReviewRow, to?: string) => void run("do that", async () => {
    const r = await actOn(action, row.id, to);
    const relay = r.relay === "local-only" ? " The relay could not be told now; messages wait here and are sent when it's back." : "";
    return `${DONE[action]}: ${senderLabel(row)}.${relay}`;
  });
  const mute = (row: ReviewRow, span: MuteFor) => void run("mute this thread", async () => {
    await muteTarget({ thread: row.threadId }, span);
    return span === "off" ? "Thread unmuted." : "Thread muted: no sound or Telegram; its messages still wait here.";
  });
  const save = (patch: SettingsPatch) => void run("save the settings", async () => {
    const s = await saveSettings(patch);
    setData((d) => (d ? { ...d, settings: { ...s, devicesOff: s.devicesOff ?? d.settings.devicesOff } } : d));
    return null;
  });

  if (refused) return <RemoteOnly what="Messages" />;
  const count = data?.rows.length ?? 0;
  return (
    <div className="flex flex-col gap-4">
      <PageHeader icon={NAV_ICON.messages} title="Messages" description={DESCRIPTION} />
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">
          {error}<Button size="sm" variant="outline" onClick={() => void load()}>Try again</Button>
        </div>
      )}
      <MessagesSearch />
      {(note ?? manageHint) && <p role="status" className="rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">{note ?? manageHint}</p>}
      <Tabs label="Messages views" idBase="messages" value={tab} onChange={setTab}
        items={[{ id: "review", label: "Review", ...(count ? { count } : {}) }, { id: "audit", label: "Audit" }]} />
      <div id={`messages-panel-${tab}`} role="tabpanel" aria-labelledby={`messages-tab-${tab}`} className="flex flex-col gap-4">
        {tab === "review" && !data && !error && <p role="status" className="text-sm text-muted-foreground">Loading messages…</p>}
        {tab === "review" && data && <>
          <SettingsBar settings={data.settings} manageHint={manageHint} busy={busy} onSave={save} />
          <MessageSwitches settings={data.settings} devices={data.devices} managers={data.managers} manageHint={manageHint} busy={busy} onSave={save} />
          <ReviewList rows={data.rows} now={Date.now()} managers={data.managers} manageHint={manageHint} busy={busy} onAct={act} onMute={mute} />
        </>}
        {tab === "audit" && <AuditTab dataVersion={dataVersion} />}
      </div>
    </div>
  );
}
