import { mintDownload, type DownloadLink } from "./workspace.files.ts";

// Dragging a file from the Files tree onto the Finder or desktop. Chromium saves what a drag's `DownloadURL` names, but
// `dragstart` must fill it synchronously and a download URL costs a request. So a file row's URL is minted ahead (after a
// short hover, or at mouse-down) and kept until just before it expires; a drag that starts without one still works inside
// the page, it just does not save a file. A minted URL is meant for one drag, so a finished drag drops it and mints the next one.
// Folders are not dragged out: minting a folder's link walks the folder, which is too heavy to do on every hover. They use
// "Download as zip" in the row menu.

/** Hover time before a link is minted, so moving the pointer down the tree does not mint one per row. */
export const HOVER_MS = 150;
/** The server keeps a link 60 s; one older than this is not handed to a drag that could start too late to use it. */
export const FRESH_MS = 40_000;
/** After a failed mint the row is left alone this long, so hovering it again does not repeat the failing request. */
export const RETRY_MS = 30_000;
const MIME = "application/octet-stream";

export interface DragSource { path: string; kind: "file" | "dir" | "blocked" }
interface Clock { now: () => number; origin: () => string; setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout }

export interface DragOut {
  /** The pointer is over the row: mint a link soon (files only). */
  hover(item: DragSource): void;
  /** The pointer left the row before the delay ran out. */
  leave(): void;
  /** Mouse down on the row: mint now (files only). */
  press(item: DragSource): void;
  /** Adds `DownloadURL` to a drag of just this file; false when no fresh link is ready. */
  apply(dt: DataTransfer, item: DragSource): boolean;
  /** The drag ended (saved or not): forget the link and mint the next. */
  done(item: DragSource): void;
}

/** `DownloadURL` value `mime:name:url`: the name may not hold ":" and the URL must be absolute. */
export const downloadUrlValue = (link: DownloadLink, origin: string): string => `${MIME}:${link.filename.replaceAll(":", "_")}:${origin}${link.url}`;

// The timers are bound: a browser throws "Illegal invocation" when its own setTimeout is called as `clock.setTimeout`.
export function makeDragOut(root: string, mint: typeof mintDownload = mintDownload, clock: Clock = { now: Date.now, origin: () => location.origin, setTimeout: setTimeout.bind(globalThis), clearTimeout: clearTimeout.bind(globalThis) }): DragOut {
  const links = new Map<string, { link: DownloadLink; at: number }>();
  const failed = new Map<string, number>();
  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fresh = (path: string) => { const l = links.get(path); return l !== undefined && clock.now() - l.at < FRESH_MS ? l : undefined; };
  const prime = (item: DragSource) => {
    if (item.kind !== "file" || fresh(item.path) || pending.has(item.path) || clock.now() - (failed.get(item.path) ?? -RETRY_MS) < RETRY_MS) return;
    pending.add(item.path);
    // A failure (a file removed meanwhile) only means this row has no drag-out for a while; the Download menu reports why.
    mint(root, item.path).then((link) => links.set(item.path, { link, at: clock.now() }), () => failed.set(item.path, clock.now())).finally(() => pending.delete(item.path));
  };
  return {
    hover(item) { clock.clearTimeout(timer); timer = clock.setTimeout(() => prime(item), HOVER_MS); },
    leave() { clock.clearTimeout(timer); },
    press: prime,
    apply(dt, item) {
      const l = item.kind === "file" ? fresh(item.path) : undefined;
      if (!l) return false;
      dt.setData("DownloadURL", downloadUrlValue(l.link, clock.origin()));
      return true;
    },
    done(item) { links.delete(item.path); prime(item); },
  };
}
