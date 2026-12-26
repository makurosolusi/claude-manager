import { readFileSync, writeFileSync } from "node:fs";
import { worktreeOf } from "../brain/brain.names.ts";

// The note `browser shot` leaves beside each shot (`<shot>.json`), so a proof can find an earlier shot of the same page.

export interface ShotNote {
  v: 1;
  at: number;
  page: string;
  /** `<width>x<height>` in pixels. */
  size: string;
  scheme?: "dark" | "light";
  /** `projectHashOf` the project it was taken in; absent on an older note. */
  project?: string;
}

/** A project key as a note holds it, never the path itself; a worker's worktree counts as its project. */
export const projectHashOf = (key: string): string => Bun.SHA256.hash(worktreeOf(key)?.parent ?? key, "hex");

/** Run in the page: its address and colour scheme (the page's own theme mark first, else the browser's preference). */
export const PAGE_PROBE = `(()=>{const h=document.documentElement,m=[h.getAttribute("data-theme"),h.getAttribute("data-mantine-color-scheme"),h.classList.contains("dark")?"dark":h.classList.contains("light")?"light":null].find(v=>v==="dark"||v==="light");return JSON.stringify({href:location.href,scheme:m||(matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light")})})()`;

export const shotNotePath = (shot: string) => `${shot}.json`;

const LOOPBACK = /^(localhost|.+\.localhost|127(\.\d+){3}|0\.0\.0\.0|\[::1?\])$/;

/**
 * What names a page across dev servers: a loopback address loses host and port; path and hash route stay readable;
 * query values (and a hash that is no route) go in only as a SHA-256. Null for anything but a web address.
 */
export function pageKeyOf(href: string): string | null {
  const u = URL.parse(href);
  if (!u || (u.protocol !== "http:" && u.protocol !== "https:")) return null;
  const isRoute = u.hash.startsWith("#/") || u.hash.startsWith("#!");
  const mark = isRoute ? u.hash.indexOf("?") : -1;
  const route = !isRoute ? "" : mark < 0 ? u.hash : u.hash.slice(0, mark);
  const hidden = [u.search, isRoute ? (mark < 0 ? "" : u.hash.slice(mark)) : u.hash];
  const secret = hidden.some((s) => s.length > 1) ? ` ${Bun.SHA256.hash(JSON.stringify(hidden), "hex")}` : "";
  return `${LOOPBACK.test(u.hostname) ? "local" : u.origin}${u.pathname}${route}${secret}`;
}

/** Writes the note of `shot` from the probe's answer; throws when the answer is no web page or the file cannot be written. */
export function writeShotNote(shot: string, probed: unknown, size: string, at: number, projectKey: string): void {
  if (typeof probed !== "string") throw new Error("the page did not say its address");
  const { href, scheme } = JSON.parse(probed) as { href?: unknown; scheme?: unknown };
  const page = typeof href === "string" ? pageKeyOf(href) : null;
  if (!page) return;
  const note: ShotNote = { v: 1, at, page, size, project: projectHashOf(projectKey), ...(scheme === "dark" || scheme === "light" ? { scheme } : {}) };
  writeFileSync(shotNotePath(shot), JSON.stringify(note), { mode: 0o600 });
}

/** The note of `shot`; null when it has none or what is there is not one. */
export function readShotNote(shot: string): ShotNote | null {
  try {
    const v = JSON.parse(readFileSync(shotNotePath(shot), "utf8")) as Partial<ShotNote> | null;
    return v?.v === 1 && Number.isFinite(v.at) && typeof v.page === "string" && typeof v.size === "string" ? (v as ShotNote) : null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`proof: the note of ${shot} cannot be read: ${(err as Error).message}`);
    return null;
  }
}
