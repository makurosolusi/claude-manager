import { words } from "../../lang/lang.ts";

/** UI copy for the detail footer (PLAN/07 §1.1): when a running Claude Code session picks up an agent change, in plain words. */
export const AGENT_LIVE_NOTE =
  "Running sessions pick this up within a few seconds; workers already busy finish with the old version. A session started with extra agent folders needs a restart.";

const SAY = words(
  { live: AGENT_LIVE_NOTE },
  { live: "Sesi yang sedang berjalan memakai perubahan ini dalam beberapa detik; pembantu yang sedang sibuk menyelesaikan tugasnya dengan versi lama. Sesi yang dimulai dengan folder agent tambahan perlu dimulai ulang." },
);
/** The note in the interface's language. */
export const agentLiveNote = (): string => SAY().live;
