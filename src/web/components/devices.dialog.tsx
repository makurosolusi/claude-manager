import { useEffect, useState } from "react";
import type { DeviceView } from "../../server/devices.store.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { isLoopbackHost, PairPhone } from "@/components/devices.pair.tsx";
import { Modal } from "@/components/managers.dialog.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Button } from "@/components/ui/button.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import { listDevices, revokeDevice } from "@/lib/managers.client.ts";

interface Props {
  open: boolean;
  onClose: () => void;
  canWrite: boolean;
  /** Test hook; defaults to the page's own hostname. */
  loopback?: boolean;
}

/** Paired devices with revoke (confirmed) and Pair a phone. No test-notification button: the server has no endpoint for it. */
export function DevicesDialog({ open, onClose, canWrite, loopback }: Props) {
  return (
    <Modal open={open} title="Devices" onClose={onClose}>
      <DevicesBody canWrite={canWrite} loopback={loopback ?? isLoopbackHost(location.hostname)} />
    </Modal>
  );
}

/** Paired devices list with revoke and Pair a phone; shared by the dialog and Settings › Access. */
export function DevicesBody({ canWrite, loopback }: { canWrite: boolean; loopback: boolean }) {
  const [devices, setDevices] = useState<DeviceView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [asking, setAsking] = useState<DeviceView | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () => listDevices().then((r) => setDevices(r.devices), (e: unknown) => setError(couldnt("load devices", (e as Error).message)));
  useEffect(() => void load(), []);

  const revoke = async (d: DeviceView) => {
    setBusy(true);
    try {
      await revokeDevice(d.id);
      setAsking(null);
      await load();
    } catch (e) {
      setError(couldnt(`revoke ${d.name}`, (e as Error).message));
      setAsking(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
      {devices === null && !error && <p role="status" className="text-sm text-muted-foreground">Loading devices…</p>}
      {devices?.length === 0 && <p className="text-sm text-muted-foreground">No paired devices yet.</p>}
      {devices && devices.length > 0 && (
        <ul className="divide-y rounded-md border">
          {devices.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-3 p-3">
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-medium">{d.name}</span>
                <span className="text-xs text-muted-foreground">Last seen <RelativeTime iso={d.lastSeenAt} /></span>
              </span>
              {canWrite && <Button type="button" size="sm" variant="outline" onClick={() => setAsking(d)} aria-label={`Revoke ${d.name}`} className="min-h-11 sm:min-h-0">Revoke</Button>}
            </li>
          ))}
        </ul>
      )}
      {canWrite && <PairPhone loopback={loopback} />}
      <ConfirmDialog
        open={asking !== null}
        title={`Revoke ${asking?.name ?? "device"}?`}
        body="This device is signed out right away and has to be paired again."
        confirmLabel="Revoke"
        destructive
        busy={busy}
        onConfirm={() => asking && void revoke(asking)}
        onCancel={() => setAsking(null)}
      />
    </>
  );
}
