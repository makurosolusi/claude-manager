import type { ModeBack, ModeBackWhy } from "../../host/task.mode.ts";
import { modeLabel } from "./workspace.model.ts";
import { words } from "../../lang/lang.ts";

// The words of "Don't ask" for one task (host/task.mode.ts): the option, its confirm and the one line that says it went back.

export const taskModeLabel = (): string => SAY().label;
export const taskModeHint = (back: string | null): string => SAY().hint(modeLabel(back));
export const taskModeConfirm = (): string => SAY().confirm;

const SAY = words(
  {
    label: "Don't ask, this task",
    confirm: "It goes back by itself when this task is done, cancelled or ready to check, when you start another one or press Stop, after 30 quiet minutes, or after 8 hours.",
    hint: (back: string) => `For this task only, then back to ${back}`, back: (mode: string, at: string, why: string) => `Back to ${mode} at ${at}: ${why}.`,
    why: {
      done: "the task is done", cancelled: "the task was cancelled", check: "the task is ready to check", "other-task": "you started another task",
      question: "your question is answered", stopped: "you pressed Stop", quiet: "nothing happened for 30 minutes", time: "8 hours are over",
      picked: "you picked another mode", refused: "Claude Code did not take \"Don't ask\"", unclear: "it could not be told whether the task goes on",
    } satisfies Record<ModeBackWhy, string>,
  },
  {
    label: "Tanpa bertanya, tugas ini",
    confirm: "Mode ini kembali sendiri saat tugasnya selesai, dibatalkan, atau siap dicek, saat Anda memulai tugas lain atau menekan Hentikan, setelah 30 menit tanpa kegiatan, atau setelah 8 jam.",
    hint: (back) => `Hanya untuk tugas ini, lalu kembali ke ${back}`, back: (mode, at, why) => `Kembali ke ${mode} pukul ${at}: ${why}.`,
    why: {
      done: "tugasnya selesai", cancelled: "tugasnya dibatalkan", check: "tugasnya siap dicek", "other-task": "Anda memulai tugas lain",
      question: "pertanyaan Anda sudah dijawab", stopped: "Anda menekan Hentikan", quiet: "tidak ada kegiatan selama 30 menit", time: "sudah lewat 8 jam",
      picked: "Anda memilih mode lain", refused: "Claude Code tidak menerima \"Tanpa bertanya\"", unclear: "tidak bisa dipastikan apakah tugasnya berlanjut",
    },
  },
);

/** "Back to Ask first at 14:05: the task is done."; null once he wrote again. */
export function modeBackLine(back: ModeBack | undefined, messages: readonly { role: string; at?: number }[]): string | null {
  if (!back || messages.some((m) => m.role === "user" && (m.at ?? 0) > back.at)) return null;
  const at = new Date(back.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return SAY().back(modeLabel(back.to), at, SAY().why[back.why]);
}
