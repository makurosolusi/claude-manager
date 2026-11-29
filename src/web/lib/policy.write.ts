import type { PolicyInput, PolicyPreview, PolicyWriteResult, SleepInput, SleepReport } from "../../server/policy.types.ts";
import type { PresetName } from "../../policy/policy.types.ts";
import { getJson } from "./api.client.ts";
import { sendJson } from "./api.write.ts";
import type { RowPatch } from "./policy.matrix.ts";

const BASE = "/api/policy";

/** Dry run: the settings changes `input` would make (writes nothing). */
export const previewPolicy = (input: PolicyInput, etag: string): Promise<PolicyPreview> =>
  sendJson("POST", `${BASE}/preview`, input, etag);

/** Applies `input` and turns the policy on (`confirm: true` is always sent; the UI confirms first). */
export const enablePolicy = (input: PolicyInput, etag: string): Promise<PolicyWriteResult> =>
  sendJson("PUT", BASE, { ...input, confirm: true }, etag);

/** Applies a preset at a scope. */
export const applyPreset = (preset: PresetName, scope: PolicyInput["scope"], etag: string, extra: Partial<PolicyInput> = {}): Promise<PolicyWriteResult> =>
  enablePolicy({ ...extra, preset, scope }, etag);

/** Turns the policy off (settings reverted, matrix kept). */
export const disablePolicy = (etag: string): Promise<PolicyWriteResult> => sendJson("DELETE", BASE, undefined, etag);

/** Starts sleep mode in the dashboard's project (`confirm: true` is always sent; the UI confirms first). */
export const startSleep = (input: Omit<SleepInput, "confirm">, etag: string): Promise<PolicyWriteResult> =>
  sendJson("PUT", `${BASE}/sleep`, { ...input, confirm: true }, etag);

/** Ends sleep mode now (also finishes an expired one): settings revert, the report stays. */
export const wakeUp = (etag: string): Promise<PolicyWriteResult> => sendJson("DELETE", `${BASE}/sleep`, undefined, etag);

/** Report text per session; defaults to the current or last sleep. */
export const fetchSleepReport = (since?: string, session?: string): Promise<SleepReport> =>
  getJson(`${BASE}/sleep/report`, { since, session });

/** Sets cells of one row. */
export const setCell = (row: string, body: RowPatch, etag: string): Promise<PolicyWriteResult> =>
  sendJson("PATCH", `${BASE}/rows/${encodeURIComponent(row)}`, body, etag);
