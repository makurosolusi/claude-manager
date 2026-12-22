import { useMemo, useState } from "react";
import { qrPath } from "@/components/telegram.qr.tsx";
import { Button } from "@/components/ui/button.tsx";
import { pairLink, type PairCode } from "@/lib/devices.add.ts";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** True when this page was opened on the computer that runs claude-manager. */
export const isLoopbackHost = (hostname: string): boolean => LOOPBACK.has(hostname);

const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

/** The code, the address to open and both as a QR code. With several addresses the owner picks the network the other device is on. */
export function PairCodeCard({ pair, expired, onCancel }: { pair: PairCode; expired: boolean; onCancel: () => void }) {
  const usable = pair.addresses.filter((a) => a.ready);
  const later = pair.addresses.filter((a) => !a.ready);
  const [picked, setPicked] = useState(usable[0]?.url);
  const address = usable.find((a) => a.url === picked) ?? usable[0];
  const qr = useMemo(() => (address ? qrPath(pairLink(address, pair.code)) : null), [address, pair.code]);
  if (expired) {
    return <p role="status" className="rounded-md border bg-background p-3 text-sm text-muted-foreground">That code has expired. Press Add a device for a new one.</p>;
  }
  return (
    <div className="flex flex-col gap-4 rounded-md border bg-background p-4">
      {usable.length > 1 && (
        <fieldset className="flex flex-col gap-1">
          <legend className="mb-1 text-sm font-medium">Which network is the other device on?</legend>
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
          <svg role="img" aria-label="QR code that opens the dashboard with this code" viewBox={`0 0 ${qr.size} ${qr.size}`} shapeRendering="crispEdges" className="size-40 shrink-0 rounded-md border bg-white">
            <path d={qr.d} fill="#000" />
          </svg>
          <div className="flex min-w-0 flex-col gap-3">
            <p className="text-sm text-muted-foreground">Scan this with the other device, or open this address there:<br /><span className="select-all break-all font-mono text-foreground">{address.url}</span></p>
            <div>
              <p className="text-sm text-muted-foreground">and type this code:</p>
              <p aria-label="Pair code" className="select-all font-mono text-3xl font-semibold tracking-[0.15em]">{pair.code}</p>
              <p className="text-xs text-muted-foreground">Works once, until {clock(pair.expiresAt)}.</p>
            </div>
          </div>
        </div>
      )}
      {later.length > 0 && <p className="text-xs text-tone-warning-fg">{later.map((a) => (a.label === new URL(a.url).hostname ? a.label : `${a.label} (${new URL(a.url).hostname})`)).join(", ")} came up after the dashboard started. Restart the dashboard to use it.</p>}
      <p className="text-xs text-muted-foreground">Over a plain http address the other device can't use its microphone, camera or system notifications: browsers allow those only over https.</p>
      <div className="flex flex-wrap items-center gap-3">
        <p role="status" className="text-sm text-muted-foreground">Waiting for the device…</p>
        <Button type="button" size="sm" variant="ghost" className="min-h-11 sm:min-h-0" onClick={onCancel}>Close</Button>
      </div>
    </div>
  );
}
