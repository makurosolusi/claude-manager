import { useMemo } from "react";
import { encode } from "uqr";
import { ExternalLink } from "lucide-react";
import { words } from "../../lang/lang.ts";

// A Telegram link as a QR code plus a tappable button: scan it from a laptop screen, or tap it on the phone itself.

const SAY = words({ open: "Open in Telegram" }, { open: "Buka di Telegram" });

/** Quiet zone, in modules, around the code. */
const QR_BORDER = 2;

/** One SVG path drawing every dark module of the code (uqr's matrix), so no raw HTML is injected. */
export function qrPath(link: string): { size: number; d: string } {
  const { data, size } = encode(link, { border: QR_BORDER });
  const d = data.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ""))).join("");
  return { size, d };
}

/** The QR code and an "Open in Telegram" link. Black on white in both themes: phone cameras read dark-on-light codes reliably. */
export function TelegramQr({ link, label, open = SAY().open }: { link: string; label: string; open?: string }) {
  const qr = useMemo(() => qrPath(link), [link]);
  return (
    <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center">
      <svg role="img" aria-label={label} viewBox={`0 0 ${qr.size} ${qr.size}`} shapeRendering="crispEdges" className="size-36 shrink-0 rounded-md border bg-white">
        <path d={qr.d} fill="#000" />
      </svg>
      <div className="flex min-w-0 flex-col gap-1">
        <a href={link} target="_blank" rel="noreferrer noopener"
          className="inline-flex min-h-11 items-center gap-1.5 rounded-md border px-3 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring sm:min-h-9">
          {open}<ExternalLink aria-hidden className="size-3.5" />
        </a>
        <span className="break-all font-mono text-xs text-muted-foreground">{link}</span>
      </div>
    </div>
  );
}
