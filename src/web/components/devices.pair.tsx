import { useMemo, useState } from "react";
import { qrPath } from "@/components/telegram.qr.tsx";
import { Button } from "@/components/ui/button.tsx";
import { pairLink, type PairCode } from "@/lib/devices.add.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    expired: "That code has expired. Press Add a device for a new one.", which: "Which network is the other device on?",
    qr: "QR code that opens the dashboard with this code", scan: "Scan this with the other device, or open this address there:",
    type: "and type this code:", codeAria: "Pair code", once: (until: string) => `Works once, until ${until}.`,
    http: "Over a plain http address the other device can't use its microphone, camera or system notifications: browsers allow those only over https.",
    waiting: "Waiting for the device…", close: "Close",
  },
  {
    expired: "Kode itu sudah kedaluwarsa. Tekan Tambah perangkat untuk kode baru.", which: "Perangkat lain ada di jaringan mana?",
    qr: "Kode QR yang membuka dashboard dengan kode ini", scan: "Pindai ini dengan perangkat lain, atau buka alamat ini di sana:",
    type: "lalu ketik kode ini:", codeAria: "Kode pemasangan", once: (until: string) => `Hanya sekali pakai, sampai ${until}.`,
    http: "Lewat alamat http biasa, perangkat lain tidak bisa memakai mikrofon, kamera atau notifikasi sistem: browser hanya mengizinkannya lewat https.",
    waiting: "Menunggu perangkat…", close: "Tutup",
  },
);

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** True when this page was opened on the computer that runs claude-manager. */
export const isLoopbackHost = (hostname: string): boolean => LOOPBACK.has(hostname);

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** The code, the address to open and both as a QR code. With several addresses the owner picks the network the other device is on. */
export function PairCodeCard({ pair, expired, onCancel }: { pair: PairCode; expired: boolean; onCancel: () => void }) {
  const usable = pair.addresses.filter((a) => a.ready);
  const [picked, setPicked] = useState(usable[0]?.url);
  const address = usable.find((a) => a.url === picked) ?? usable[0];
  const qr = useMemo(() => (address ? qrPath(pairLink(address, pair.code)) : null), [address, pair.code]);
  const t = SAY();
  if (expired) {
    return <p role="status" className="rounded-md border bg-background p-3 text-sm text-muted-foreground">{t.expired}</p>;
  }
  return (
    <div className="flex flex-col gap-4 rounded-md border bg-background p-4">
      {usable.length > 1 && (
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-sm font-medium">{t.which}</legend>
          {usable.map((a) => (
            <label key={a.url} className="flex min-h-11 cursor-pointer items-center gap-3 text-sm sm:min-h-8">
              <input type="radio" name="device-address" checked={a === address} onChange={() => setPicked(a.url)} className="size-4 shrink-0 accent-primary" />
              <span className="flex min-w-0 flex-wrap gap-x-2">{a.label}<span className="break-all font-mono text-xs leading-5 text-muted-foreground">{new URL(a.url).host}</span></span>
            </label>
          ))}
        </fieldset>
      )}
      {address && qr && (
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
          <svg role="img" aria-label={t.qr} viewBox={`0 0 ${qr.size} ${qr.size}`} shapeRendering="crispEdges" className="size-40 shrink-0 rounded-md border bg-white">
            <path d={qr.d} fill="#000" />
          </svg>
          <div className="flex min-w-0 flex-col gap-3">
            <p className="text-sm text-muted-foreground">{t.scan}<br /><span className="select-all break-all font-mono text-foreground">{address.url}</span></p>
            <div>
              <p className="text-sm text-muted-foreground">{t.type}</p>
              <p aria-label={t.codeAria} className="select-all font-mono text-3xl font-semibold tracking-[0.15em]">{pair.code}</p>
              <p className="text-xs text-muted-foreground">{t.once(clock(pair.expiresAt))}</p>
            </div>
          </div>
        </div>
      )}
      <p className="text-xs text-muted-foreground">{t.http}</p>
      <div className="flex flex-wrap items-center gap-3">
        <p role="status" className="text-sm text-muted-foreground">{t.waiting}</p>
        <Button type="button" size="sm" variant="ghost" className="min-h-11 sm:min-h-0" onClick={onCancel}>{t.close}</Button>
      </div>
    </div>
  );
}
