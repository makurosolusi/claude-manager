import { cleanPart } from "../control/peer.identity.ts";
import { TAG_LEN, type Address, type Candidate, type Resolved } from "./peers.types.ts";

// Manager addresses: "device:project[-N]" (e.g. "air-malik:claude-smart-model"), made from a label "<machine> · <project> [N]".
// When two devices share a name the address gets "#<first 4 id chars>" to tell them apart.

const LABEL_SEP = " · ";
const lower = (s: string) => s.toLowerCase();

/** The part of a label after the machine ("claude-smart-model 2"), or the whole label when it has no machine part. */
export const labelTail = (label: string): string => {
  const i = label.indexOf(LABEL_SEP);
  return i < 0 ? label : label.slice(i + LABEL_SEP.length);
};

/** "air-malik:claude-smart-model-2" for a device name and a manager label. */
export const formatAddress = (deviceName: string, label: string): string =>
  `${cleanPart(deviceName) || "device"}:${cleanPart(labelTail(label)) || "manager"}`;

/** The id that never changes for a manager: "<deviceId>/<label tail>". */
export const stableId = (deviceId: string, label: string): string => `${deviceId}/${labelTail(label)}`;

/** Splits "device:project[#TAG]"; null when it has no device or no project. */
export function parseAddress(text: string): Address | null {
  const m = /^\s*([^:#\s]+):([^#\s]+)(?:#([0-9A-Za-z]+))?\s*$/.exec(text);
  if (!m?.[1] || !m[2]) return null;
  return { device: m[1], project: m[2], ...(m[3] ? { tag: m[3].toUpperCase() } : {}) };
}

/** The managers `addr` can mean among `all`: an exact device and project (case-insensitive), narrowed by the tag when given. */
export function resolveAddress(addr: string, all: readonly Candidate[]): Resolved {
  const a = parseAddress(addr);
  const hits = a
    ? all.filter((c) => lower(cleanPart(c.deviceName)) === lower(a.device) && lower(cleanPart(labelTail(c.label))) === lower(a.project) && (!a.tag || c.deviceId.startsWith(a.tag.slice(0, TAG_LEN))))
    : [];
  const [only] = hits;
  if (only && hits.length === 1) return { ok: true, match: only };
  return { ok: false, reason: hits.length ? "ambiguous" : "none", candidates: hits };
}

/** A call address "name@project.device"; project and device are absent in the shorter forms. */
export interface CallAddress { name: string; project?: string; device?: string }

/** A project or device name as an address part: lowercase, anything but letters and digits (dots included) turned into "-". */
export const callPart = (s: string): string => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** Splits "kambing", "kambing@project" or "kambing@project.device"; null for anything else (an old "device:project" address too). */
export function parseCallAddress(text: string): CallAddress | null {
  const m = /^\s*([A-Za-z][A-Za-z0-9-]*)(?:@([A-Za-z0-9_-]+)(?:\.([A-Za-z0-9_.-]+))?)?\s*$/.exec(text);
  if (!m?.[1]) return null;
  const project = m[2] ? callPart(m[2]) : "";
  const device = m[3] ? callPart(m[3]) : "";
  return { name: m[1].toLowerCase(), ...(project ? { project } : {}), ...(device ? { device } : {}) };
}

/** "kambing@nguirim.air-malik": the call name, the project and the device name. */
export const formatCallAddress = (name: string, project: string, deviceName: string): string =>
  `${callPart(name)}@${callPart(project) || "project"}.${callPart(deviceName) || "device"}`;

/** `a` as short as the viewer allows: same project and device = "kambing", same device = "kambing@nguirim", else the full address. */
export function shortAddress(a: Required<CallAddress>, here: { project?: string; device?: string } = {}): string {
  if (!here.device || callPart(here.device) !== a.device) return `${a.name}@${a.project}.${a.device}`;
  return here.project && callPart(here.project) === a.project ? a.name : `${a.name}@${a.project}`;
}

/** The address of `c` that is unique among `all`: plain, or with "#TAG" when another device has the same name and project. */
export function uniqueAddress(c: Candidate, all: readonly Candidate[]): string {
  const plain = formatAddress(c.deviceName, c.label);
  const clash = all.some((o) => o.deviceId !== c.deviceId && lower(formatAddress(o.deviceName, o.label)) === lower(plain));
  return clash ? `${plain}#${c.deviceId.slice(0, TAG_LEN)}` : plain;
}
