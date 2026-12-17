import type { Database } from "bun:sqlite";
import { knownFolders } from "../claude/claude.projects.ts";
import { openDb } from "../db/db.schema.ts";

/** The registered project folders as the host reads them: from data.db (its `sessions` table, like the files API), opened on first use and kept until dispose. */
export interface HostProjects {
  folders(): string[];
  dispose(): void;
}

export function hostProjects(open: () => Database = openDb): HostProjects {
  let db: Database | null = null;
  return {
    // Throws when data.db cannot be opened or read; the caller decides what a missing list means.
    folders: () => knownFolders((db ??= open())),
    dispose: () => {
      db?.close();
      db = null;
    },
  };
}
