const MB_PER_GB = 1024;

/** Memory in MB: "340 MB", or "1.2 GB" from 1 GB up. */
export const fmtMb = (mb: number): string => (mb >= MB_PER_GB ? `${(mb / MB_PER_GB).toFixed(1)} GB` : `${Math.round(mb)} MB`);

const MAX_REASON_CHARS = 80;

/** A scan error cut down for display: no "process scan: " prefix, at most 80 characters. */
export function shortReason(error: string): string {
  const s = error.replace(/^process scan:\s*/, "").trim();
  return s.length > MAX_REASON_CHARS ? `${s.slice(0, MAX_REASON_CHARS - 1)}…` : s;
}

/** The one-line Claude Code summary, e.g. "3 Claude Code processes · 1.2 GB"; null when none run. */
export function claudeLine(count: number, rssMb: number): string | null {
  return count > 0 ? `${count} Claude Code process${count === 1 ? "" : "es"} · ${fmtMb(rssMb)}` : null;
}
