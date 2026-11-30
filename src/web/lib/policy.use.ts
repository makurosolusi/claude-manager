import { useState } from "react";
import type { AgentRow } from "../../server/agents.types.ts";
import type { PolicyInput, PolicyResponse, PolicyRow } from "../../server/policy.types.ts";
import { useApi } from "./api.client.ts";
import { canUndo, type SavePin, writeTag } from "./etag.pin.ts";
import { type Failure, policyFailure, savePolicy } from "./policy.write.ts";

/** `GET /api/policy` with the shared refresh tick; `data` stays undefined while loading or on error (surfaces then render nothing). */
export const usePolicy = (tick: number) => useApi<PolicyResponse>("/api/policy", {}, tick);

/** Row governing an agent: its own, else `unknown` (externals and roles without a row). */
export function rowForAgent(rows: readonly PolicyRow[] | undefined, agent: Pick<AgentRow, "name" | "kind">): PolicyRow | undefined {
  if (!rows) return undefined;
  const unknown = rows.find((r) => r.kind === "unknown");
  if (agent.kind === "external") return unknown;
  return rows.find((r) => r.row === agent.name && r.kind !== "unknown") ?? unknown;
}

/** What a save stored and what puts it back. */
export interface Saved { text: string; undo: PolicyInput; undoText: string; undone: boolean }

/**
 * Immediate writes with Undo. Undo carries the etag its save returned, never a refetched one, so a newer change is a
 * 412 instead of being overwritten.
 */
export function usePolicyWrite(policy: PolicyResponse | undefined, refetch: () => void) {
  const [pin, setPin] = useState<SavePin | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<Saved | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const page = policy?.etag ?? "";
  const write = async (input: PolicyInput, next: Saved, etag: string) => {
    setBusy(true);
    setFailure(null);
    try {
      const res = await savePolicy(input, etag);
      setPin({ etag: res.etag, page });
      setSaved(next);
      refetch();
    } catch (e) {
      setFailure(policyFailure(e));
    } finally {
      setBusy(false);
    }
  };
  return {
    busy, saved, failure, setFailure, canUndo: canUndo(pin, page), close: () => setSaved(null),
    fail: (e: unknown) => setFailure(policyFailure(e)),
    save: (input: PolicyInput, text: string, undo: PolicyInput, undoText: string) => void write(input, { text, undo, undoText, undone: false }, writeTag(pin, page)),
    undo: () => { if (saved && !saved.undone && pin) void write(saved.undo, { ...saved, text: saved.undoText, undone: true }, pin.etag); },
  };
}
