import { useEffect, useState } from "react";
import { dnsLabel, ipUrl, nameUrl } from "../../nodes/remotes.label.ts";

// Which address the page shows and links for a tunnel. The name (http://<label>.localhost:<port>/) is the default: Chrome and
// Firefox (84+) resolve *.localhost to loopback themselves. Safari asks the OS, and some macOS releases do not (verified: macOS 15.6.1 does) 
// (https://bugs.webkit.org/show_bug.cgi?id=160504, comments 19-20). So the page probes the name once at runtime instead of sniffing the
// user agent, and falls back to 127.0.0.1 when the probe fails while the tunnel is up.

/** How long the one probe may take before it counts as failed. */
export const NAME_PROBE_TIMEOUT_MS = 5_000;
/** The probe's image: served by every dashboard version, and a cross-origin <img> needs no CORS. */
const PROBE_PATH = "favicon.ico";

/** Result of the name probe: not run yet (or running), the name loaded, or it did not. */
export type NameProbe = "pending" | "ok" | "failed";

/**
 * The address to show and open for a tunnel, plus the note to show when it fell back to 127.0.0.1: `label` is null until the remote
 * accepted its label (an older release refuses that Host), or the probe failed while the tunnel is connected (Safari on a Mac whose resolver lacks *.localhost,
 * or just too slow: the note does not guess which).
 */
export function tunnelAddress(name: string, label: string | null, port: number, connected: boolean, probe: NameProbe): { url: string; host: string; note: string | null } {
  const ip = (note: string) => ({ url: ipUrl(port), host: `127.0.0.1:${port}`, note });
  if (label === null) return ip(`Update claude-manager on ${name} to use ${dnsLabel(name)}.localhost. Using 127.0.0.1.`);
  if (connected && probe === "failed") return ip(`Couldn't open ${label}.localhost from this browser; using 127.0.0.1.`);
  return { url: nameUrl(label, port), host: `${label}.localhost:${port}`, note: null };
}

/** Loads `url` as an image once; resolves true on load, false on error or after `timeoutMs`. */
export function probeImage(url: string, timeoutMs = NAME_PROBE_TIMEOUT_MS): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image();
    const done = (ok: boolean) => { clearTimeout(timer); img.onload = img.onerror = null; resolve(ok); };
    const timer = setTimeout(() => done(false), timeoutMs);
    img.onload = () => done(true);
    img.onerror = () => done(false);
    img.src = url;
  });
}

/** Probes a tunnel's name once per page load; again only when the tunnel (re)connects or its port changes. */
export function useNameProbe(label: string | null, port: number, connected: boolean): NameProbe {
  const [probe, setProbe] = useState<NameProbe>("pending");
  useEffect(() => {
    if (!connected || label === null) return;
    let live = true;
    setProbe("pending");
    void probeImage(`${nameUrl(label, port)}${PROBE_PATH}`).then((ok) => { if (live) setProbe(ok ? "ok" : "failed"); });
    return () => { live = false; };
  }, [label, port, connected]);
  return probe;
}

/** `url` with `?home=<port>` of this dashboard, so the remote dashboard it opens can link back here; unchanged without a port. */
export function withHome(url: string, port: string | number): string {
  const p = String(port);
  return p ? `${url}${url.includes("?") ? "&" : "?"}home=${p}` : url;
}
