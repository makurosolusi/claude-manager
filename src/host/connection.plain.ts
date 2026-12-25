import type { ConnSwitchCause, ConnSwitchEvent } from "../claude/connections.types.ts";

// The one plain Indonesian line for a chat that moved to a backup connection, or came back (Telegram and the chat's turn
// line). No ids, no "failover", no status codes. `facts` are optional: without them the sentence leaves out the model,
// the image note and the time, and still reads naturally.

/** What is known about the entry the chat moved to, and when the top entry is usable again (ms epoch). */
export interface PlainFacts { model?: string; vision?: boolean; until?: number | null; busy?: boolean; usedPct?: number }

const pad = (n: number) => String(n).padStart(2, "0");
const hour = (ms: number) => `jam ${pad(new Date(ms).getHours())}:${pad(new Date(ms).getMinutes())}`;
const REJECTED = new Set<ConnSwitchCause>(["401", "403", "expiry"]);

/** The chat's line while it waits because `name` has no balance and nothing else is free (`until`: when the first one is, ISO). */
export function balanceWait(name: string, until: string | null): string {
  const at = until ? new Date(until) : null;
  const when = at ? `at about ${pad(at.getHours())}:${pad(at.getMinutes())}` : "when a connection works again";
  return `The balance of ${name} is empty. This chat waits and goes on by itself ${when}`;
}

/** "Kuota X habis, sementara pakai M lewat koneksi Y; gambar tetap terbaca. Kembali otomatis sekitar jam 14:00." */
export function plainMove(cause: ConnSwitchCause, from: string | null, to: string, f: PlainFacts = {}): string {
  const via = f.model ? `${f.model} lewat koneksi ${to}` : `koneksi ${to}`;
  const image = f.vision === true ? "; gambar tetap terbaca" : f.vision === false ? "; gambar belum terbaca" : "";
  const back = f.until ? ` Kembali otomatis sekitar ${hour(f.until)}.` : "";
  if (REJECTED.has(cause)) return `Token ${from ?? "Claude"} ditolak; sementara pakai ${via}${image}. Ganti token di Settings › Claude.`;
  if (cause === "billing") return `Saldo ${from ?? "Claude"} habis, sementara pakai ${via}${image}.${back || ` ${from ?? "Claude"} dicek lagi otomatis.`}`;
  if (cause === "429" && f.usedPct !== undefined) return `${f.usedPct}% kuota ${from ?? "Claude"} sudah terpakai, sisanya tidak cukup untuk permintaan ini; sementara pakai ${via}${image}.${back}`;
  if (cause === "429" && f.busy) return `${from ?? "Claude"} sedang membatasi permintaan, sementara pakai ${via}${image}.${back}`;
  if (cause === "429") return `Kuota ${from ?? "Claude"} habis, sementara pakai ${via}${image}.${back}`;
  if (cause === "refused") return `${from ?? "Claude"} menolak permintaan, sementara pakai ${via}${image}.${back}`;
  return `${from ?? "Claude"} sedang tidak terjangkau, sementara pakai ${via}${image}.${back}`;
}

/** The owner's line for an event, or null when there is nothing to say (no destination, or the owner chose it). */
export function plainSwitch(ev: ConnSwitchEvent, f: PlainFacts = {}): string | null {
  if (!ev.to) return null;
  if (ev.kind === "back-to-primary") return `Kembali ke ${ev.to.name}.`;
  if (ev.kind === "switch" || ev.kind === "dead") return plainMove(ev.cause, ev.from?.name ?? null, ev.to.name, { ...f, busy: ev.busy, usedPct: ev.usedPct });
  return null;
}
