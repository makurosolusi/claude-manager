import type * as NotesEditor from "@/components/notes.editor.entry.ts";
import { words } from "../../lang/lang.ts";

/** The editor bundle served by src/server/notes.editor.assets.ts (NOTES_EDITOR_PREFIX); like Monaco it stays out of the dashboard bundle. */
const EDITOR_JS = "/assets/notes/notes.editor.entry.js";
const EDITOR_CSS = "/assets/notes/notes.editor.entry.css";

const SAY = words(
  { failed: "The note editor could not be loaded. Check your connection and try again." },
  { failed: "Editor catatan tidak bisa dimuat. Periksa koneksi Anda lalu coba lagi." },
);

let loading: Promise<typeof NotesEditor> | null = null;

/** Loads the note editor and its stylesheet once; a failed load can be retried by calling again. */
export function loadNotesEditor(): Promise<typeof NotesEditor> {
  if (!loading) {
    if (!document.querySelector(`link[href="${EDITOR_CSS}"]`)) document.head.append(Object.assign(document.createElement("link"), { rel: "stylesheet", href: EDITOR_CSS }));
    // A variable URL: the bundler leaves it alone, and the browser fetches it from the server at run time.
    const url: string = EDITOR_JS;
    loading = (import(/* @vite-ignore */ url) as Promise<typeof NotesEditor>).catch((e: unknown) => {
      loading = null;
      throw new Error(SAY().failed, { cause: e });
    });
  }
  return loading;
}
