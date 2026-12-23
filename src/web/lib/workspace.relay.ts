import { words } from "../../lang/lang.ts";
import type { WorkerView } from "../../host/workers.types.ts";

// Messaging one running worker: Claude Code has no outside API for it (only its TUI can), so the owner's words go to the
// chat's main session as a normal turn that asks it to relay them with SendMessage. Same path as the composer: a send
// during a running turn waits in the session's input and is read when that turn ends.

const SAY = words(
  {
    terminal: "This session runs in a terminal. Message the helper there (select it in the agents panel).", readOnly: "This dashboard is read-only, so messages cannot be sent here.",
    stopped: "The helper is not running.", noId: "The helper has no agent id yet; try again in a moment.",
  },
  {
    terminal: "Sesi ini berjalan di terminal. Kirim pesan ke pembantu dari sana (pilih di panel agents).", readOnly: "Dasbor ini hanya bisa dibaca, jadi pesan tidak bisa dikirim dari sini.",
    stopped: "Pembantu ini tidak berjalan.", noId: "Pembantu ini belum punya agent id; coba lagi sebentar.",
  },
);
/** Why the box is off for a session a terminal runs: only that terminal can reach its helpers. */
export const terminalRelayNote = (): string => SAY().terminal;

/** The turn the manager gets for one message to a worker. */
export function relayText(w: Pick<WorkerView, "name" | "type" | "agentId">, text: string): string {
  return `[Owner → ${w.name || w.type} (agentId ${w.agentId})] ${text.trim()}\n\nRelay this to that worker with SendMessage (to: "${w.agentId}"). Don't stop or restart it, and reply to me only if it answers.`;
}

/** Why the relay box can't send, or null when it can: a worker it can address that still runs, in a chat the host runs. */
export function relayBlock(w: Pick<WorkerView, "status" | "agentId">, o: { terminal: boolean; readOnly: boolean }): string | null {
  if (o.terminal) return terminalRelayNote();
  if (o.readOnly) return SAY().readOnly;
  if (w.status !== "running") return SAY().stopped;
  return w.agentId ? null : SAY().noId;
}
