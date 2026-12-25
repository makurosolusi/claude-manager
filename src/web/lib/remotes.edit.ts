import { REMOTES_SAY } from "./remotes.words.ts";

export const PORT_MIN = 1024;
export const PORT_MAX = 65535;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

export interface RemoteEditForm { name: string; alias: string; localPort: string }
export interface RemoteEditPatch { name?: string; alias?: string; localPort?: number }

/** Why the local port text is not usable, or null when it is a whole port number. */
export function portProblem(text: string): string | null {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return REMOTES_SAY().badPortNumber;
  const n = Number(t);
  return n < PORT_MIN || n > PORT_MAX ? REMOTES_SAY().badPortRange(PORT_MIN, PORT_MAX) : null;
}

/** First problem with the form, or null; the server still has the last word (a port in use, a taken name). */
export function editProblem(f: RemoteEditForm, hasTunnel: boolean): string | null {
  if (!NAME_RE.test(f.name.trim())) return REMOTES_SAY().badName;
  if (!f.alias.trim()) return REMOTES_SAY().needAddress;
  return hasTunnel ? portProblem(f.localPort) : null;
}

/** Only the fields that differ from the current values, so an untouched field is never sent. */
export function editPatch(before: { name: string; alias: string; localPort: number | null }, f: RemoteEditForm): RemoteEditPatch {
  const patch: RemoteEditPatch = {};
  if (f.name.trim() !== before.name) patch.name = f.name.trim();
  if (f.alias.trim() !== before.alias) patch.alias = f.alias.trim();
  if (before.localPort !== null && Number(f.localPort.trim()) !== before.localPort) patch.localPort = Number(f.localPort.trim());
  return patch;
}
