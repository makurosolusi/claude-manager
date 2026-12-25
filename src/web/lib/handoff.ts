import type { ManagerRecord } from "../../host/host.types.ts";
import { words } from "../../lang/lang.ts";

// Handing a session between the terminal and the web: when the host can do it safely, what to show while it works, and the
// command that reopens the session in a terminal. Pure; the host's own `mode` verb does the switch and still refuses unsafe cases.

export type HandoffTarget = ManagerRecord["mode"];

const SAY = words(
  {
    toChat: "Continue in web", toTerminal: "Return to terminal", waitTitle: "Continue after this turn?", waitBody: "It is working; continue after this turn?",
    waitConfirm: "Wait and continue", waiting: "Waiting for this turn to end…", switching: "Switching…",
    approvals: "It is waiting for your approval. Answer it first; switching would deny it.", working: "It is working. Try again when this turn ends.",
    untrusted: "First open this folder in Claude once to trust it",
    switchingTo: (to: "terminal" | "web") => `Switching to ${to}…`,
    clickToCancel: "Click to cancel.", resumeTitle: "Now in your terminal", resumeBody: "Run this in the project folder to carry on there:",
    copy: "Copy command", copied: "Copied", copyFailed: "Could not copy; select the command and copy it.", close: "Close",
  },
  {
    toChat: "Lanjutkan di web", toTerminal: "Kembali ke terminal", waitTitle: "Lanjutkan setelah giliran ini?", waitBody: "Sedang bekerja; lanjutkan setelah giliran ini?",
    waitConfirm: "Tunggu lalu lanjutkan", waiting: "Menunggu giliran ini selesai…", switching: "Berpindah…",
    approvals: "Sedang menunggu persetujuan Anda. Jawab dulu; berpindah akan menolaknya.", working: "Sedang bekerja. Coba lagi setelah giliran ini selesai.",
    untrusted: "Buka dulu folder ini di Claude sekali untuk mempercayainya",
    switchingTo: (to) => `Berpindah ke ${to}…`,
    clickToCancel: "Klik untuk batal.", resumeTitle: "Sekarang di terminal Anda", resumeBody: "Jalankan ini di folder proyek untuk lanjut di sana:",
    copy: "Salin perintah", copied: "Tersalin", copyFailed: "Tidak bisa menyalin; pilih perintahnya lalu salin.", close: "Tutup",
  },
);

/** The words of the handoff button, its wait dialog and the line under it. */
export const handoffWords = () => SAY();
/** Menu / button label for handing the session to `to`. */
export const HANDOFF_LABEL: Readonly<Record<HandoffTarget, string>> = { get chat() { return SAY().toChat; }, get terminal() { return SAY().toTerminal; } };

/** What the host knows about the session right now. `untrusted` is set only when the host knows the folder is not trusted. */
export interface HandoffState {
  working: boolean;
  approvals: boolean;
  untrusted?: boolean;
}

export type Gate = { kind: "ready" } | { kind: "wait" } | { kind: "blocked"; reason: string };

/** Pending approvals block both ways; working waits for the web and blocks the terminal; an untrusted folder blocks the terminal. */
export function gateFor(s: HandoffState, to: HandoffTarget): Gate {
  if (s.approvals) return { kind: "blocked", reason: SAY().approvals };
  if (s.working) return to === "chat" ? { kind: "wait" } : { kind: "blocked", reason: SAY().working };
  if (to === "terminal" && s.untrusted) return { kind: "blocked", reason: SAY().untrusted };
  return { kind: "ready" };
}

/** The state a manager record shows: a turn or worker running, an approval or question open. */
export function stateOf(m: Pick<ManagerRecord, "status" | "waitingOn"> & { workers?: number }): HandoffState {
  return {
    working: m.status === "working" || m.status === "starting" || m.waitingOn?.kind === "workers" || (m.workers ?? 0) > 0,
    approvals: m.status === "needs_you" || m.waitingOn?.kind === "owner",
  };
}

/** The exact command that reopens `sessionId` in a terminal, run in the project folder. */
export const resumeCommand = (sessionId: string): string => `claude --resume ${sessionId}`;

/** The composer's placeholder while a mode switch is in flight (the draft stays in the box, unsent); undefined when none is. */
export const switchingPlaceholder = (busy: string | null, from: HandoffTarget): string | undefined =>
  busy === "mode" ? SAY().switchingTo(from === "chat" ? "terminal" : "web") : undefined;

const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

export type Phase = { name: "idle" } | { name: "waiting" } | { name: "switching" } | { name: "error"; message: string };

/**
 * One handoff to `to`. `request` switches at once when safe, or waits; `feed` takes each new state from the host's events and
 * switches the moment the turn has ended. The switch runs once, so a message is never sent twice or into a half-switched session.
 */
export function createHandoff(to: HandoffTarget, run: () => Promise<unknown> | void, onPhase: (p: Phase) => void, describe: (e: unknown) => string = why) {
  let phase: Phase = { name: "idle" };
  const set = (p: Phase) => { phase = p; onPhase(p); };
  const go = async () => {
    set({ name: "switching" });
    try {
      await run();
      set({ name: "idle" });
    } catch (e) {
      set({ name: "error", message: describe(e) });
    }
  };
  return {
    get phase() { return phase; },
    request(s: HandoffState): void {
      if (phase.name === "switching" || phase.name === "waiting") return;
      const g = gateFor(s, to);
      if (g.kind === "ready") void go();
      else if (g.kind === "wait") set({ name: "waiting" });
      else set({ name: "error", message: g.reason });
    },
    feed(s: HandoffState): void {
      if (phase.name === "waiting" && gateFor(s, to).kind === "ready") void go();
    },
    cancel(): void { if (phase.name === "waiting" || phase.name === "error") set({ name: "idle" }); },
  };
}
