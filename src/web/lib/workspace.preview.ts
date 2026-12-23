import { useCallback, useEffect, useRef, useState } from "react";
import { apiJson, whyFailed } from "@/lib/workspace.files.ts";
import { projectPath } from "@/lib/workspace.mention.ts";
import { words } from "../../lang/lang.ts";

// The Preview tab's data: REST for targets, the iframe's postMessage feed, and the mapping from a served URL to a project file.
// Wire shapes follow PLAN/plan.workspace-phase4.md (Data shapes).

export type Detect = { scripts: { name: string; run: string; hmr: boolean }[]; staticEntry: string | null; ports: { port: number; pid: number; name: string }[] };
export type PreviewInfo = { id: string; kind: "static" | "port"; target: number | null; port: number; state: "up" | "down"; hmr: boolean };
export type PreviewMsg = { cm: "preview"; v: 1; kind: "console" | "error" | "nav"; level?: "log" | "info" | "warn" | "error"; text: string; source?: { url: string; line: number; col: number } };
export type PreviewTarget = { kind: "static" } | { kind: "port"; port: number };

const SAY = words(
  {
    load: (why: string) => `Couldn't load previews. ${why}`,
    detect: (why: string) => `Couldn't look for something to preview. ${why}`,
    start: (why: string) => `Couldn't start the preview. ${why}`,
    close: (why: string) => `Couldn't close the preview. ${why}`,
  },
  {
    load: (why) => `Gagal memuat daftar pratinjau. ${why}`,
    detect: (why) => `Gagal mencari yang bisa dipratinjau. ${why}`,
    start: (why) => `Gagal memulai pratinjau. ${why}`,
    close: (why) => `Gagal menutup pratinjau. ${why}`,
  },
);

/** Console and error lines the panel keeps; older ones drop first. */
export const LOG_MAX = 500;
const LIST_MS = 3000;
const DETECT_MS = 10_000;
const KINDS = new Set(["console", "error", "nav"]);
const TEXT_MAX = 4000;
const BASE = "/api/workspace/preview";
const q = (root: string) => `root=${encodeURIComponent(root)}`;

/** The preview listener's origin; it is its own port, so the page's scripts and the preview's never share one. */
export const previewOrigin = (info: Pick<PreviewInfo, "port">, host: string = location.hostname): string => `http://${host}:${info.port}`;

/** A message from the preview iframe, or null. Accepted only from that iframe's window AND the preview's origin, and only in the plan's shape. */
export function parsePreviewMessage(e: { data: unknown; source: unknown; origin: string }, frame: unknown, origin: string): PreviewMsg | null {
  if (!frame || e.source !== frame || e.origin !== origin) return null;
  const d = e.data as Partial<PreviewMsg> | null;
  if (!d || typeof d !== "object" || d.cm !== "preview" || d.v !== 1 || !KINDS.has(d.kind as string) || typeof d.text !== "string") return null;
  const src = d.source;
  const source = src && typeof src.url === "string" && Number.isFinite(src.line) && Number.isFinite(src.col) ? { url: src.url, line: src.line, col: src.col } : undefined;
  return { cm: "preview", v: 1, kind: d.kind!, level: d.level, text: d.text.slice(0, TEXT_MAX), source };
}

/** `log` plus `entry`, newest last, at most `max` kept. */
export const pushLog = <T,>(log: readonly T[], entry: T, max = LOG_MAX): T[] => [...log, entry].slice(-max);

/**
 * The project file a served URL came from, or null. Static previews serve files by path, Vite serves modules as `/src/App.tsx?t=<stamp>`;
 * the query and hash are dropped, `/` is the static entry, and internal paths (`/@vite`, `/__cm`, `node_modules`) are not project files.
 */
export function fileFromUrl(url: string, entry: string | null = null): string | null {
  let path: string;
  try { path = decodeURIComponent(new URL(url, "http://preview.invalid").pathname); } catch { return null; /* a malformed URL names no file */ }
  if (/^\/(@|__cm\/)|(^|\/)node_modules\//.test(path)) return null;
  path = path.replace(/^\/+/, "");
  if (path === "") path = entry ?? "";
  else if (path.endsWith("/")) path += "index.html";
  return projectPath(path);
}

/** Targets, detection and the probed state of one project's previews. `enabled`: read once; `poll`: keep reading (only while the Preview tab shows). */
export function usePreviews(root: string, enabled: boolean, poll: boolean) {
  const [detect, setDetect] = useState<Detect | null>(null);
  const [items, setItems] = useState<PreviewInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef({ list: false, detect: false });
  const loadList = useCallback(async () => {
    if (busy.current.list) return;
    busy.current.list = true;
    try { setItems((await apiJson<{ items: PreviewInfo[] }>("GET", `${BASE}?${q(root)}`)).items); setError(null); }
    catch (e) { setError(SAY().load(whyFailed(e))); }
    finally { busy.current.list = false; }
  }, [root]);
  const loadDetect = useCallback(async () => {
    if (busy.current.detect) return;
    busy.current.detect = true;
    try { setDetect(await apiJson<Detect>("GET", `${BASE}/detect?${q(root)}`)); }
    catch (e) { setError(SAY().detect(whyFailed(e))); }
    finally { busy.current.detect = false; }
  }, [root]);
  useEffect(() => {
    if (!enabled) return;
    void loadList(); void loadDetect();
    if (!poll) return;
    const a = setInterval(() => void loadList(), LIST_MS);
    const b = setInterval(() => void loadDetect(), DETECT_MS);
    return () => { clearInterval(a); clearInterval(b); };
  }, [enabled, poll, loadList, loadDetect]);

  /** Starts (or reuses) a preview of `target`; returns it, or null with `error` set. */
  const add = async (target: PreviewTarget): Promise<PreviewInfo | null> => {
    try { const info = await apiJson<PreviewInfo>("POST", `${BASE}?${q(root)}`, { json: target }); await loadList(); return info; }
    catch (e) { setError(SAY().start(whyFailed(e))); return null; }
  };
  const remove = async (id: string) => {
    try { await apiJson("DELETE", `${BASE}?${q(root)}&id=${encodeURIComponent(id)}`); await loadList(); }
    catch (e) { setError(SAY().close(whyFailed(e))); }
  };
  return { detect, items, error, add, remove, refresh: () => { void loadList(); void loadDetect(); } };
}
export type PreviewsApi = ReturnType<typeof usePreviews>;
