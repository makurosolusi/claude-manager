import { words } from "../../lang/lang.ts";

/** The words of the New manager dialog and its fields. */
export const NEW_SAY = words(
  {
    title: "New manager", loading: "Loading projects…", separate: "Start a separate manager instead of the pinned one", cancel: "Cancel",
    working: "Working…", continuePinned: "Continue pinned manager", start: "Start",
  },
  {
    title: "Manager baru", loading: "Memuat proyek…", separate: "Mulai manager terpisah, bukan manager bawaan proyek", cancel: "Tidak jadi",
    working: "Memproses…", continuePinned: "Lanjutkan manager bawaan", start: "Mulai",
  },
);

export const FIELDS_SAY = words(
  {
    project: "Project", otherFolder: "Other folder…", folder: "Folder path", folderHint: "An absolute path, for example /Users/you/code/app.", folderPlaceholder: "/absolute/path",
    agent: "Agent", agentHint: (name: string) => `Leave as ${name} to use the division above.`, firstMessage: "First message (optional)",
  },
  {
    project: "Proyek", otherFolder: "Folder lain…", folder: "Lokasi folder", folderHint: "Lokasi lengkap, misalnya /Users/anda/code/app.", folderPlaceholder: "/lokasi/lengkap",
    agent: "Agent", agentHint: (name) => `Biarkan ${name} untuk memakai division di atas.`, firstMessage: "Pesan pertama (boleh dikosongkan)",
  },
);
