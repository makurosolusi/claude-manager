// Pure parsers for the macOS tools the app advisor reads: `lsappinfo`, `top` and `vm_stat`. Output shapes are only loosely
// documented, so every parser returns nothing (never a guess) on text it doesn't understand.

/** One app from `lsappinfo list`. `type` is Foreground, UIElement (menu bar) or BackgroundOnly. */
export interface LsApp { asn: string; name: string; bundleId: string | null; bundlePath: string; execPath: string; pid: number; type: string }
/** Memory of one process from `top`, in bytes. */
export interface TopMem { footprintBytes: number; compressedBytes: number }

const KIB = 1024;
const UNITS: Record<string, number> = { B: 1, K: KIB, M: KIB ** 2, G: KIB ** 3, T: KIB ** 4 };
const HEAD = /^\s*\d+\)\s+"(.*)"\s+ASN:(0x[0-9a-f]+-0x[0-9a-f]+):/i;
const quoted = (block: string, key: string) => new RegExp(`${key}="([^"]*)"`).exec(block)?.[1] ?? null;

/** Apps from `lsappinfo list`; blocks without a pid, a bundle path or a type are skipped. */
export function parseLsappinfoList(text: string): LsApp[] {
  const apps: LsApp[] = [];
  for (const block of text.split(/\n\s*\n/)) {
    const head = HEAD.exec(block.trimStart().split("\n")[0] ?? "");
    const pid = Number(/\bpid = (\d+)/.exec(block)?.[1]);
    const type = quoted(block, "type");
    const bundlePath = quoted(block, "bundle path");
    if (!head || !pid || !type || !bundlePath) continue;
    apps.push({ asn: head[2]!.toLowerCase(), name: head[1]!, bundleId: quoted(block, "bundleID"), bundlePath, execPath: quoted(block, "executable path") ?? bundlePath, pid, type });
  }
  return apps;
}

/** The front app's ASN from `lsappinfo front` (`ASN:0x0-0x2002:`), or null. */
export const parseFront = (text: string): string | null => /ASN:(0x[0-9a-f]+-0x[0-9a-f]+)/i.exec(text)?.[1]?.toLowerCase() ?? null;

/** `top` size column ("4113K", "1.5G", "12M+", "700B-") to bytes. */
function topBytes(cell: string): number | null {
  const m = /^(\d+(?:\.\d+)?)([BKMGT])?[+-]?$/.exec(cell);
  return m ? Math.round(Number(m[1]) * UNITS[m[2] ?? "B"]!) : null;
}

/** Per-pid footprint and compressed bytes from `top -l 1 -stats pid,mem,cmprs`; empty when the PID/MEM/CMPRS header isn't there. */
export function parseTopMem(text: string): Map<number, TopMem> {
  const out = new Map<number, TopMem>();
  const lines = text.split("\n");
  const at = lines.findIndex((l) => /^\s*PID\s+MEM\s+CMPRS\s*$/.test(l));
  if (at < 0) return out;
  for (const line of lines.slice(at + 1)) {
    const [pid, mem, cmp] = line.trim().split(/\s+/);
    const footprintBytes = topBytes(mem ?? "");
    const compressedBytes = topBytes(cmp ?? "");
    if (!/^\d+$/.test(pid ?? "") || footprintBytes === null || compressedBytes === null) continue;
    out.set(Number(pid), { footprintBytes, compressedBytes });
  }
  return out;
}

/** The compressor's ratio (logical pages stored / pages it occupies) from `vm_stat`; 1 when it can't be read or is below 1. */
export function compressorRatio(vmStat: string): number {
  const pages = (name: string) => Number(new RegExp(`^Pages ${name}:\\s+(\\d+)`, "m").exec(vmStat)?.[1] ?? 0);
  const stored = pages("stored in compressor");
  const occupied = pages("occupied by compressor");
  return occupied > 0 && stored >= occupied ? stored / occupied : 1;
}
