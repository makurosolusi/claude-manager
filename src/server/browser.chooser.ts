import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { countDownloads, makeUploadDir } from "../browser/browser.downloads.ts";
import type { CdpChooser } from "./browser.cdp.ts";
import type { TermWs } from "./managers.term.ts";
import type { ServerFrame } from "./managers.types.ts";

// Files in and out of a page the owner holds (v2 plan wave 4). In: a page's file chooser (intercepted by the CDP
// watcher, browser.watch.ts) goes to the owner's viewers as bchooser; the owner answers with
// POST /api/browser/sessions/:id/upload (answerUpload below, written to a hidden folder of the session's downloads
// folder, then put into the input) or cancels with bchooser {cancel}. Out: each watched session's downloads count, as
// bdownloads on joining and when it changes (a cheap poll while anyone watches).

const MB = 1024 * 1024;
/** Most bytes one upload to a file chooser may carry, all files together. */
export const UPLOAD_MAX_BYTES = 50 * MB;
/** Most files one upload may carry. */
export const UPLOAD_MAX_FILES = 20;
/** How often the downloads folders of watched sessions are counted. */
export const DOWNLOADS_POLL_MS = 2000;
/** An uploaded file's name is cut to this many UTF-8 bytes (file systems allow 255), its extension kept when short. */
const UPLOAD_NAME_MAX_BYTES = 200;
const EXT_MAX_BYTES = 32;
const FALLBACK_NAME = "file";
const STATUS = { ok: 200, badRequest: 400, conflict: 409, tooLarge: 413 } as const;

export type UploadResult = { status: number; ok: boolean; error?: string };
type Send = (ws: TermWs, frame: ServerFrame) => void;
type Refusal = { status: number; error: string } | null;

export interface PageFilesHooks {
  send: Send;
  refuse: (ws: TermWs, id: string, status: number, error: string) => void;
  /** The sockets with input rights watching a session. */
  drivers: (id: string) => TermWs[];
  /** Every session someone watches now. */
  watched: () => string[];
  /** The binput gate: input rights and the owner in control. */
  gate: (ws: TermWs, id: string) => Refusal;
  chooserOf: (id: string) => CdpChooser | null;
  fill: (id: string, files: string[]) => Promise<void>;
  cancel: (id: string) => void;
  pollMs?: number;
}

/** The bchooser frame for a chooser, or for its close (null). */
export const chooserFrame = (id: string, c: CdpChooser | null): ServerFrame => (c ? { type: "bchooser", id, multiple: c.multiple } : { type: "bchooser", id, closed: true });

const bytes = (s: string) => Buffer.byteLength(s, "utf8");

/** The longest start of `s` (whole characters) that fits in `max` UTF-8 bytes. */
function cutBytes(s: string, max: number): string {
  let out = "";
  for (const ch of s) {
    if (bytes(out) + bytes(ch) > max) break;
    out += ch;
  }
  return out;
}

/** A name safe to write in our own folder: the last path part, no control characters, not hidden, at most 200 bytes. */
export function safeName(raw: string): string {
  const name = basename(raw.replaceAll("\\", "/")).replace(/[\0-\x1f/]/g, "_").replace(/^\.+/, "");
  if (bytes(name) <= UPLOAD_NAME_MAX_BYTES) return name || FALLBACK_NAME;
  const ext = extname(name);
  const keep = bytes(ext) <= EXT_MAX_BYTES ? ext : "";
  return cutBytes(name.slice(0, name.length - keep.length), UPLOAD_NAME_MAX_BYTES - bytes(keep)) + keep || FALLBACK_NAME;
}

let target: ((id: string, files: File[]) => Promise<UploadResult>) | null = null;

/** Answers the open file chooser of a session with the owner's files (the upload route); refused when no live view runs. */
export function answerUpload(id: string, files: File[]): Promise<UploadResult> {
  if (!target) return Promise.resolve({ status: STATUS.conflict, ok: false, error: `no file chooser is open in ${id}` });
  return target(id, files);
}

/** The page-files side of one broker. */
export function createPageFiles(h: PageFilesHooks) {
  const counts = new Map<string, number>();
  /** Upload folders given to a chooser and not removed yet: the session and the CDP page session they went to. */
  const uploads: { id: string; page: string; dir: string }[] = [];

  function countFrame(id: string): ServerFrame {
    const count = countDownloads(id);
    counts.set(id, count);
    return { type: "bdownloads", id, count };
  }

  function poll() {
    const ids = new Set(h.watched());
    for (const id of counts.keys()) if (!ids.has(id)) counts.delete(id);
    for (const id of ids) {
      const before = counts.get(id);
      const frame = countFrame(id);
      if (before !== undefined && frame.type === "bdownloads" && frame.count === before) continue;
      for (const ws of h.drivers(id)) h.send(ws, frame);
    }
  }
  const timer = setInterval(() => {
    try {
      poll();
    } catch (err) {
      console.warn(`dashboard: browser downloads count failed: ${(err as Error).message}`);
    }
  }, h.pollMs ?? DOWNLOADS_POLL_MS);

  async function answer(id: string, files: File[]): Promise<UploadResult> {
    const c = h.chooserOf(id);
    if (!c) return { status: STATUS.conflict, ok: false, error: `no file chooser is open in ${id}` };
    if (!files.length) return { status: STATUS.badRequest, ok: false, error: 'files: pick at least one file (multipart field "files")' };
    if (files.length > UPLOAD_MAX_FILES) return { status: STATUS.tooLarge, ok: false, error: `files: at most ${UPLOAD_MAX_FILES} at once` };
    if (!c.multiple && files.length > 1) return { status: STATUS.badRequest, ok: false, error: "files: this chooser takes one file" };
    if (files.reduce((n, f) => n + f.size, 0) > UPLOAD_MAX_BYTES) return { status: STATUS.tooLarge, ok: false, error: `files: at most ${UPLOAD_MAX_BYTES / MB} MB together` };
    let dir: string | null = null;
    let current = "the files";
    const paths: string[] = [];
    try {
      dir = makeUploadDir(id);
      // Each file in its own numbered folder, so two files with the same name keep it (the page sees the name).
      for (const [i, f] of files.entries()) {
        current = JSON.stringify(f.name.slice(0, 80));
        const sub = join(dir, String(i));
        mkdirSync(sub);
        paths.push(join(sub, safeName(f.name)));
        writeFileSync(paths[i]!, new Uint8Array(await f.arrayBuffer()));
      }
    } catch (err) {
      if (dir) rmSync(dir, { recursive: true, force: true });
      return { status: STATUS.badRequest, ok: false, error: `could not save ${current} for the page: ${(err as Error).message}` };
    }
    try {
      await h.fill(id, paths);
    } catch (err) {
      rmSync(dir, { recursive: true, force: true });
      return { status: STATUS.conflict, ok: false, error: (err as Error).message };
    }
    // Chrome reads the file only when the page does (a probe showed a page reading it after removal gets NotFoundError),
    // so the folder stays until that page navigates or closes, the session ends, or the reap's 1 h sweep.
    uploads.push({ id, page: c.session, dir });
    return { status: STATUS.ok, ok: true };
  }

  /** Removes the upload folders of a session (only those given to `page`'s chooser, when set). */
  function cleanup(id: string, page?: string) {
    for (const u of uploads.filter((x) => x.id === id && (page === undefined || x.page === page))) {
      rmSync(u.dir, { recursive: true, force: true });
      uploads.splice(uploads.indexOf(u), 1);
    }
  }
  target = answer;

  return {
    /** A chooser opened or closed: tell the session's viewers with input rights. */
    chooser(id: string, c: CdpChooser | null) {
      for (const ws of h.drivers(id)) h.send(ws, chooserFrame(id, c));
    },
    /** A viewer with input rights joined: the open chooser and the downloads count. */
    joined(ws: TermWs, id: string) {
      const c = h.chooserOf(id);
      if (c) h.send(ws, chooserFrame(id, c));
      h.send(ws, countFrame(id));
    },
    /** bchooser {id, cancel: true} from the owner. */
    cancel(ws: TermWs, frame: { id: string; cancel?: unknown }) {
      if (frame.cancel !== true) return h.refuse(ws, frame.id, STATUS.badRequest, "bchooser: cancel must be true");
      const denied = h.gate(ws, frame.id);
      if (denied) return h.refuse(ws, frame.id, denied.status, denied.error);
      h.cancel(frame.id);
    },
    /** A page navigated or closed (its uploads go), or (no page) the session ended (all of its uploads go). */
    cleanup,
    stop() {
      clearInterval(timer);
      if (target === answer) target = null;
    },
  };
}
