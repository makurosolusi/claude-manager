import { useEffect, useEffectEvent, useState } from "react";
import type { DeviceView } from "../../server/devices.store.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { PairCodeCard } from "@/components/devices.pair.tsx";
import { DeviceName } from "@/components/name.mark.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { OpenAddress } from "@/components/settings.bind.open.tsx";
import { Button } from "@/components/ui/button.tsx";
import { loadSession, sendJson } from "@/lib/api.write.ts";
import { newDevice, onAddDevice, type PairCode } from "@/lib/devices.add.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { listDevices, revokeDevice } from "@/lib/managers.client.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    loadFail: "load the devices", addFail: "add a device", removeFail: (name: string) => `remove ${name}`,
    loading: "Loading devices…", none: "No other devices yet.", lastSeen: "Last seen", remove: "Remove",
    removeAria: (name: string) => `Remove ${name}`, connected: (name: string) => `${name} is connected.`, add: "Add a device",
    notHere: "New devices are added on the computer that runs claude-manager.",
    removeTitle: (name: string | undefined) => `Remove ${name ?? "device"}?`,
    removeBody: "This device loses access right away. To use it again, add it again.",
  },
  {
    loadFail: "memuat perangkat", addFail: "menambah perangkat", removeFail: (name: string) => `menghapus ${name}`,
    loading: "Memuat perangkat…", none: "Belum ada perangkat lain.", lastSeen: "Terakhir terlihat", remove: "Hapus",
    removeAria: (name: string) => `Hapus ${name}`, connected: (name: string) => `${name} sudah terhubung.`, add: "Tambah perangkat",
    notHere: "Perangkat baru ditambahkan di komputer yang menjalankan claude-manager.",
    removeTitle: (name: string | undefined) => `Hapus ${name ?? "perangkat"}?`,
    removeBody: "Perangkat ini langsung kehilangan akses. Untuk memakainya lagi, tambahkan lagi.",
  },
);

const PAIR_CODE_PATH = "/api/devices/pair-code";
/** How often the list is read again while a code waits for its device. */
const WAIT_POLL_MS = 2000;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The code on screen, and the devices there were when it was made: any other id is the new device. */
interface Adding { pair: PairCode; known: readonly string[] }

/** Settings › System › Other devices: the computers and phones that may open this dashboard, Remove, and Add a device (only on this computer or through the owner's tunnel). */
export function DevicesBody({ canWrite }: { canWrite: boolean }) {
  const [devices, setDevices] = useState<DeviceView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<DeviceView | null>(null);
  const [busy, setBusy] = useState(false);
  /** Opened on the owner's own computer or through his tunnel: the only places the server makes codes for. Unknown until the session answers. */
  const [owner, setOwner] = useState<boolean>();
  const [adding, setAdding] = useState<Adding | null>(null);
  const [expired, setExpired] = useState(false);
  const [joined, setJoined] = useState<string | null>(null);
  const t = SAY();

  const load = async () => {
    try {
      const { devices: now } = await listDevices();
      setDevices(now);
      setError(null);
      return now;
    } catch (e) {
      setError(COULDNT()(SAY().loadFail, msg(e)));
      return null;
    }
  };
  useEffect(() => {
    void load();
    loadSession().then((s) => setOwner(s.local === true || s.tunnel === true), (e: unknown) => setError(COULDNT()(SAY().loadFail, msg(e))));
  }, []);

  const add = async () => {
    setBusy(true);
    setJoined(null);
    setExpired(false);
    try {
      const known = (await listDevices()).devices.map((d) => d.id);
      setAdding({ pair: await sendJson<PairCode>("POST", PAIR_CODE_PATH, {}, "*"), known });
      setError(null);
    } catch (e) {
      setError(COULDNT()(SAY().addFail, msg(e)));
    } finally {
      setBusy(false);
    }
  };
  const asked = useEffectEvent(() => void add());
  useEffect(() => (owner && canWrite ? onAddDevice(() => asked()) : undefined), [owner, canWrite]);

  const check = useEffectEvent(async (a: Adding) => {
    const fresh = newDevice(a.known, (await load()) ?? []);
    if (fresh) { setJoined(fresh.name); setAdding(null); }
    else if (Date.parse(a.pair.expiresAt) <= Date.now()) setExpired(true);
  });
  useEffect(() => {
    if (!adding || expired || adding.pair.addresses.length === 0) return;
    return startVisiblePoll(() => check(adding), WAIT_POLL_MS);
  }, [adding, expired]);

  const remove = async (d: DeviceView) => {
    setBusy(true);
    try {
      await revokeDevice(d.id);
      setJoined(null);
      await load();
    } catch (e) {
      setError(COULDNT()(SAY().removeFail(d.name), msg(e)));
    } finally {
      setAsking(null);
      setBusy(false);
    }
  };

  return (
    <>
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
      {devices === null && !error && <p role="status" className="text-sm text-muted-foreground">{t.loading}</p>}
      {devices?.length === 0 && <p className="text-sm text-muted-foreground">{t.none}</p>}
      {devices && devices.length > 0 && (
        <ul className="flex flex-col gap-1">
          {devices.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-3 rounded-md bg-foreground/[0.04] p-3">
              <span className="flex min-w-0 flex-col">
                <DeviceName name={d.name} className="text-sm font-medium" />
                <span className="text-xs text-muted-foreground">{t.lastSeen} <RelativeTime iso={d.lastSeenAt} clock /></span>
              </span>
              {canWrite && <Button type="button" size="sm" variant="outline" onClick={() => setAsking(d)} aria-label={t.removeAria(d.name)} className="min-h-11 sm:min-h-0">{t.remove}</Button>}
            </li>
          ))}
        </ul>
      )}
      {joined && <p role="status" className="text-sm font-medium text-tone-success-fg">{t.connected(joined)}</p>}
      {adding && (adding.pair.addresses.length > 0 ? <PairCodeCard key={adding.pair.code} pair={adding.pair} expired={expired} onCancel={() => setAdding(null)} /> : <OpenAddress />)}
      {canWrite && owner && (!adding || expired) && (
        <Button type="button" variant="outline" disabled={busy} onClick={() => void add()} className="min-h-11 w-full sm:min-h-0 sm:w-auto sm:self-start">{t.add}</Button>
      )}
      {canWrite && owner === false && <p className="text-sm text-muted-foreground">{t.notHere}</p>}
      <ConfirmDialog
        open={asking !== null}
        title={t.removeTitle(asking?.name)}
        body={t.removeBody}
        confirmLabel={t.remove}
        destructive
        busy={busy}
        onConfirm={() => asking && void remove(asking)}
        onCancel={() => setAsking(null)}
      />
    </>
  );
}
