// Names a person reads where a record only has an id, a folder key or a code. A missing name is said in words, never as the id.
import { words } from "../../lang/lang.ts";
import { jobSubject, type Job } from "../../jobs/job.types.ts";
import { fmtTime } from "./format.ts";

const SAY = words(
  {
    gone: "a manager that is gone", manager: "Manager", unnamedManager: "Unnamed manager", untitled: "Untitled chat", job: "Scheduled job", other: "Stopped for another reason",
    stop: { end_turn: "Finished", tool_use: "Used a tool", max_tokens: "Reply too long", stop_sequence: "Reached a stop mark", pause_turn: "Paused", refusal: "Declined", model_context_window_exceeded: "Memory full" } as Record<string, string>,
  },
  {
    gone: "manager yang sudah tidak ada", manager: "Manager", unnamedManager: "Manager tanpa nama", untitled: "Chat tanpa judul", job: "Tugas terjadwal", other: "Berhenti karena hal lain",
    stop: { end_turn: "Selesai", tool_use: "Memakai tool", max_tokens: "Balasan terlalu panjang", stop_sequence: "Sampai di tanda berhenti", pause_turn: "Dijeda", refusal: "Ditolak", model_context_window_exceeded: "Ingatan penuh" },
  },
);

export type ManagerLabel = (id: string) => string;

/** The first letter upper case, for a name that starts a line. */
export const startCap = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** A manager's name; `nameOf` knows the managers that exist. */
export const managerName = (id: string, nameOf?: (id: string) => string | undefined): string => nameOf?.(id)?.trim() || SAY().gone;
/** Said while the managers list has not arrived: nothing is known to be gone yet. */
export const someManager = (): string => SAY().manager;
/** A manager that exists (on another machine) but reports no name. */
export const unnamedManager = (): string => SAY().unnamedManager;

/** A chat's title; an unnamed one is told apart by when it started. */
export const chatName = (title: string | null | undefined, startedAt?: string | null): string =>
  title?.trim() || (startedAt ? `${SAY().untitled}, ${fmtTime(startedAt)}` : SAY().untitled);

export const jobName = (job?: Pick<Job, "type" | "agent" | "brief">): string => (job ? jobSubject(job) : SAY().job);

/** Why a reply stopped, in words. */
export const stopWords = (code: string): string => (Object.hasOwn(SAY().stop, code) ? SAY().stop[code]! : SAY().other);
