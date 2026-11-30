import { useState } from "react";
import type { PresetDef } from "../../policy/policy.types.ts";
import type { PresetsResponse } from "../../server/presets.types.ts";
import { useApi } from "./api.client.ts";
import { sendJson } from "./api.write.ts";
import { canUndo, type SavePin, writeTag } from "./etag.pin.ts";
import { type Failure, policyFailure } from "./policy.write.ts";

const BASE = "/api/policy/presets";
export const usePresets = (tick: number) => useApi<PresetsResponse>(BASE, {}, tick);

/** A preset as the editor sends it. */
export interface PresetDraft extends PresetDef { name: string; notes: string }
/** One change: the request and the notice it ends with. */
export interface PresetChange { method: "POST" | "PUT" | "PATCH" | "DELETE"; path: string; body?: unknown; text: string }
const at = (id: string) => `${BASE}/${encodeURIComponent(id)}`;
export const pick = (id: string, name: string, confirm: boolean): PresetChange => ({ method: "PUT", path: `${at(id)}/use`, body: confirm ? { confirm } : {}, text: `Done · Preset: ${name}` });
export const create = (draft: PresetDraft, confirm: boolean): PresetChange => ({ method: "POST", path: BASE, body: { ...draft, use: true, ...(confirm ? { confirm } : {}) }, text: `Done · Created and switched to ${draft.name.trim()}` });
export const duplicate = (from: string, draft: PresetDraft): PresetChange => ({ method: "POST", path: BASE, body: { ...draft, from }, text: `Done · Created ${draft.name.trim()}` });
export const edit = (id: string, draft: PresetDraft, confirm: boolean): PresetChange => ({ method: "PATCH", path: at(id), body: { ...draft, ...(confirm ? { confirm } : {}) }, text: `Done · Saved ${draft.name.trim()}` });
export const remove = (id: string, name: string, active: boolean): PresetChange => ({ method: "DELETE", path: at(id), text: `Done · Deleted ${name}${active ? "; Auto is used now" : ""}` });

/** Preset writes with Undo, which carries the etag its save returned (a newer change is a 412, never overwritten). */
export function usePresetWrite(data: PresetsResponse | undefined, refetch: () => void) {
  const [pin, setPin] = useState<SavePin | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<{ text: string; undone: boolean } | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const page = data?.etag ?? "";
  const send = async (c: PresetChange, etag: string, undone: boolean): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setFailure(null);
    try {
      const res = await sendJson<PresetsResponse>(c.method, c.path, c.body, etag);
      setPin({ etag: res.etag, page });
      setSaved({ text: c.text, undone });
      refetch();
      return true;
    } catch (e) {
      setFailure(policyFailure(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return {
    busy, saved, failure, setFailure, canUndo: canUndo(pin, page) && !saved?.undone, close: () => setSaved(null),
    save: (c: PresetChange) => send(c, writeTag(pin, page), false),
    undo: () => { if (pin) void send({ method: "POST", path: `${BASE}/undo`, body: {}, text: "Undone · back as it was" }, pin.etag, true); },
  };
}
