import type { UiEvent } from "../src/host/chat.events.ts";
import { WorkerRegistry } from "../src/host/workers.registry.ts";
import type { WorkersFile } from "../src/host/workers.unsafe.ts";

export const MID = "11111111-2222-4333-8444-555555555555"; // test-only
export const T0 = Date.parse("2026-11-28T10:00:00.000Z"); // test-only

/** `writes` = the unsafe ids of each write (null = removed); `files` = each whole file. */
export function reg(o: { transcriptOf?: (id: string) => string | null } = {}) {
  const files: (WorkersFile | null)[] = [];
  const writes: (string[] | null)[] = [];
  const writeUnsafe = (_id: string, f: WorkersFile | null) => void (files.push(f), writes.push(f?.unsafe ?? null));
  const r = new WorkerRegistry({ managerId: MID, now: () => T0, writeUnsafe, transcriptOf: o.transcriptOf ?? (() => null) });
  return { r, files, writes };
}

export const agentCall = (id: string, input: Record<string, unknown>): UiEvent => ({ type: "message", msgId: "m", text: "", toolUses: [{ id, name: "Agent", input }] });
export const result = (toolUseId: string, preview: string, isError = false): UiEvent => ({ type: "tool_result", toolUseId, isError, preview });
export const bash = (parent: string, id: string, command: string): UiEvent => ({ type: "worker", parentToolUseId: parent, kind: "assistant", toolUses: [{ id, name: "Bash", input: { command } }] });
export const answered = (parent: string, id: string): UiEvent => ({ type: "worker", parentToolUseId: parent, kind: "user", toolResults: [id] });
export const BG = { subagent_type: "Explore", description: "Check the repo", prompt: "Run git status.", run_in_background: true };
