import { useEffect, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { LineMark } from "@/components/settings.mark.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { getSession, loadSession } from "@/lib/api.write.ts";
import { applyBind, canFollow, openInSettings, openWhenUp, portOf, REAL_OPEN, shareUrl, type RebindAnswer } from "@/lib/bind.client.ts";
import { requestAddDevice } from "@/lib/devices.add.ts";
import { failureOf } from "@/lib/smart.client.ts";
import type { SessionInfo } from "../../server/agents.types.ts";
import { words } from "../../lang/lang.ts";

/** The two settings that take effect only when the dashboard restarts on them. */
export const BIND_KEYS: readonly string[] = ["dashboardHost", "dashboardPort"];

const addr = (b: { host: string; port: number }) => `${b.host}:${b.port}`;
const SAY = words(
  {
    tunnel: "You are connected through a tunnel, so this page can't follow: after the restart, reconnect your tunnel to the new port within 30 seconds, or the change reverts.",
    ask: "The dashboard restarts on the saved address and port, and this page moves there by itself. Open terminals in the dashboard close; chats and helpers keep running. If the new address is not confirmed within 30 seconds, the old one comes back.",
    manual: (port: string) => `This page can't follow (you are connected through a tunnel or another name). Reconnect your tunnel to port ${port}, or open the new address, within 30 seconds, or the change reverts.`,
    gaveUp: "Nothing answered at the new address; the old one comes back by itself.",
    restarting: "Restarting. This page opens the new address as soon as it answers.",
    addFirst: "Other devices must be added first.", addDevice: "Add a device",
    title: "Restart the dashboard on the new address?", applyNow: "Apply now",
    reverted: (attempted: string, why: string | null, previous: string) => `${attempted} did not work (${why ?? "no confirmation"}), so ${previous} is back.`,
  },
  {
    tunnel: "Anda tersambung lewat tunnel, jadi halaman ini tidak bisa ikut pindah: setelah restart, sambungkan lagi tunnel Anda ke port baru dalam 30 detik, atau perubahan dibatalkan.",
    ask: "Dashboard restart di alamat dan port yang tersimpan, dan halaman ini pindah ke sana sendiri. Terminal yang terbuka di dashboard ditutup; chat dan helper tetap berjalan. Kalau alamat baru tidak dikonfirmasi dalam 30 detik, alamat lama kembali.",
    manual: (port) => `Halaman ini tidak bisa ikut pindah (Anda tersambung lewat tunnel atau nama lain). Sambungkan lagi tunnel Anda ke port ${port}, atau buka alamat baru, dalam 30 detik, atau perubahan dibatalkan.`,
    gaveUp: "Tidak ada jawaban di alamat baru; alamat lama kembali sendiri.",
    restarting: "Sedang restart. Halaman ini membuka alamat baru begitu alamat itu menjawab.",
    addFirst: "Perangkat lain harus ditambahkan dulu.", addDevice: "Tambah perangkat",
    title: "Restart dashboard di alamat baru?", applyNow: "Terapkan sekarang",
    reverted: (attempted, why, previous) => `${attempted} tidak berhasil (${why ?? "tidak ada konfirmasi"}), jadi ${previous} dipakai lagi.`,
  },
);
/** The question before a restart on a new address; through a tunnel it also says what to do. */
export const applyQuestion = (): string => (getSession()?.tunnel === true ? `${SAY().ask} ${SAY().tunnel}` : SAY().ask);

/** Restarts the dashboard on the saved address and follows it there. `before` runs first (saving the address), under the same busy and error state. */
export function useBindApply(onDone?: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [applied, setApplied] = useState<{ answer: RebindAnswer; state: "restarting" | "manual" | "gave-up" } | null>(null);

  const apply = async (before?: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await before?.();
      const answer = await applyBind();
      // Through a tunnel (or a proxy's name) this page can't reach the new address by itself: the owner must.
      const follow = canFollow(answer.urls, getSession()?.tunnel === true, window.location.hostname);
      setApplied({ answer, state: follow ? "restarting" : "manual" });
      if (!follow) return;
      if (!(await openWhenUp(answer.urls, answer.confirmWithinMs, { ...REAL_OPEN, open: openInSettings }))) setApplied({ answer, state: "gave-up" });
      onDone?.();
    } catch (err) {
      setError(failureOf(err).text);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, applied, apply };
}

/** What happens after "Apply now": where the dashboard went, and what the owner has to do if this page can't follow. */
export function BindApplied({ applied: { answer, state } }: { applied: NonNullable<ReturnType<typeof useBindApply>["applied"]> }) {
  const link = shareUrl(answer.urls);
  return (
    <div role="status" className="flex flex-col gap-1 text-xs text-muted-foreground">
      <span>
        {state === "manual" ? SAY().manual(String(portOf(answer.urls))) : state === "gave-up" ? SAY().gaveUp : SAY().restarting}
      </span>
      {link && <span className="break-all font-mono">{link}</span>}
    </div>
  );
}

/** Next to an address other devices can reach: they need a code first, so an address alone is not enough. */
export function AddDevicesFirst() {
  return (
    <div className="flex w-full flex-wrap items-center gap-2 text-xs text-muted-foreground sm:justify-end">
      {SAY().addFirst}
      <Button type="button" size="sm" variant="outline" className="min-h-11 sm:min-h-0" onClick={requestAddDevice}>{SAY().addDevice}</Button>
    </div>
  );
}

/** "Apply now" under the address and port: restarts the dashboard on the saved values and moves this page along. */
export function BindApply({ onDone }: { onDone: () => void }) {
  const [asking, setAsking] = useState(false);
  const { busy, error, applied, apply } = useBindApply(onDone);
  const [reverted, setReverted] = useState<SessionInfo["bindReverted"]>(getSession()?.bindReverted ?? null);

  useEffect(() => {
    let alive = true;
    loadSession().then((s) => { if (alive) setReverted(s.bindReverted ?? null); }, () => undefined); // no session: the note is only a hint
    return () => { alive = false; };
  }, []);

  const t = SAY();
  return (
    <div className="flex flex-col items-start gap-2 sm:items-end">
      <ConfirmDialog open={asking} title={t.title} body={applyQuestion()} confirmLabel={t.applyNow} busy={busy} onCancel={() => setAsking(false)} onConfirm={() => { setAsking(false); void apply(); }} />
      {!applied && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setAsking(true)}>{t.applyNow}</Button>}
      {error && <span role="alert" className="text-xs text-tone-danger-fg"><LineMark icon={TriangleAlert} small />{error}</span>}
      {reverted && !applied && (
        <span role="status" className="text-xs text-tone-warning-fg">
          <LineMark icon={TriangleAlert} small />{t.reverted(addr(reverted.attempted), reverted.reason || null, addr(reverted.previous))}
        </span>
      )}
      {applied && <BindApplied applied={applied} />}
    </div>
  );
}
