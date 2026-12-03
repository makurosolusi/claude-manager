import type * as Monaco from "@/components/workspace.monaco.ts";

/** The Monaco bundle served by src/server/monaco.assets.ts (MONACO_PREFIX); it is kept out of the dashboard bundle on purpose. */
const MONACO_JS = "/assets/monaco/workspace.monaco.js";
const MONACO_CSS = "/assets/monaco/workspace.monaco.css";

let loading: Promise<typeof Monaco> | null = null;

/** Loads the editor module and its stylesheet once; a failed load can be retried by calling again. */
export function loadMonaco(): Promise<typeof Monaco> {
  if (!loading) {
    if (!document.querySelector(`link[href="${MONACO_CSS}"]`)) {
      const link = Object.assign(document.createElement("link"), { rel: "stylesheet", href: MONACO_CSS });
      document.head.append(link);
    }
    // A variable URL: the bundler leaves it alone, and the browser fetches it from the server at run time.
    const url: string = MONACO_JS;
    loading = (import(/* @vite-ignore */ url) as Promise<typeof Monaco>).catch((e: unknown) => {
      loading = null;
      throw new Error("The editor could not be loaded. Check your connection and try again.", { cause: e });
    });
  }
  return loading;
}
