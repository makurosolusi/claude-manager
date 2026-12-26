import { readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { entries, readRange, SUBAGENT_READ_MAX_BYTES } from "./subagent.read.ts";

// Which web addresses a chat (and its helpers) already looked up: every WebSearch result and every WebFetch input that
// did not fail, read from the transcripts. Only these may be read for a hover card (docs/plans/hover-cards.md).

/** Helper transcripts read per chat, newest first. */
export const HELPER_FILES_MAX = 20;
/** Transcripts whose links are remembered; past it the cache starts over. */
const CACHE_MAX = 500;

/** Address (fragment removed) -> the title a search gave it, if any. */
export type LookedUp = ReadonlyMap<string, { title?: string }>;

type Json = Record<string, any>; // transcript entries are internal to Claude Code and change between versions

/** An http(s) address as it would be requested, without its fragment; null for anything else. */
export function normalAddress(text: string): string | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null; // not an address: it gets no card data
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  url.hash = "";
  return url.href;
}

/**
 * The links of one search, from the tool's structured result alone (`results` holds link lists and the search model's
 * prose as strings). The text of a result is never read: the prose in it can write a `Links: [` line that looks exactly
 * like the tool's own, so an injected address would be fetched on hover. Helper transcripts keep only the text, so their
 * searches give plain cards.
 */
function searchLinks(structured: Json | undefined): { url: string; title?: string }[] {
  const results: Json[] = Array.isArray(structured?.results) ? structured.results : [];
  return results.flatMap((r) => (Array.isArray(r?.content) ? r.content : []))
    .flatMap((l: Json) => (typeof l?.url === "string" ? [{ url: l.url, ...(typeof l.title === "string" && l.title ? { title: l.title } : {}) }] : []));
}

function linksIn(path: string): Map<string, { title?: string }> {
  const found = new Map<string, { title?: string }>();
  const add = (address: string, title?: string) => {
    const url = normalAddress(address);
    if (url && (title || !found.has(url))) found.set(url, title ? { title } : {});
  };
  const { text, start } = readRange(path, "end", SUBAGENT_READ_MAX_BYTES);
  if (!text.includes('"WebSearch"') && !text.includes('"WebFetch"')) return found;
  const calls = new Map<string, { name: string; input: Json }>();
  for (const e of entries(text, start > 0)) {
    const blocks: Json[] = Array.isArray(e.message?.content) ? e.message.content : [];
    for (const b of blocks) {
      if (e.type === "assistant" && b?.type === "tool_use" && (b.name === "WebSearch" || b.name === "WebFetch")) {
        calls.set(String(b.id), { name: b.name, input: b.input ?? {} });
      } else if (e.type === "user" && b?.type === "tool_result" && b.is_error !== true) {
        // A refused or failed call is not a lookup: a denied fetch must not be made later by a hover.
        const call = calls.get(String(b.tool_use_id));
        if (call?.name === "WebFetch" && typeof call.input.url === "string") add(call.input.url);
        if (call?.name === "WebSearch") for (const l of searchLinks(e.toolUseResult)) add(l.url, l.title);
      }
    }
  }
  return found;
}

const cache = new Map<string, { size: number; links: Map<string, { title?: string }> }>();

/** The size of `path`, or null when it is gone. */
function fileStat(path: string): { size: number; mtimeMs: number } | null {
  try {
    return statSync(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`link lookup: stat ${path}: ${(err as Error).message}`, { cause: err });
  }
}

function helperFiles(main: string): string[] {
  const dir = join(dirname(main), basename(main, ".jsonl"), "subagents");
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`link lookup: list ${dir}: ${(err as Error).message}`, { cause: err });
  }
  return names
    .filter((n) => n.startsWith("agent-") && n.endsWith(".jsonl"))
    .flatMap((n) => {
      const path = join(dir, n);
      const st = fileStat(path);
      return st ? [{ path, mtime: st.mtimeMs }] : [];
    })
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, HELPER_FILES_MAX)
    .map((f) => f.path);
}

/** Every address the chat whose transcript is `main` looked up, its helpers' too. Re-read only for files that grew. */
export function lookedUp(main: string): LookedUp {
  const all = new Map<string, { title?: string }>();
  for (const path of [main, ...helperFiles(main)]) {
    const st = fileStat(path);
    if (!st) continue;
    let hit = cache.get(path);
    if (hit?.size !== st.size) {
      hit = { size: st.size, links: linksIn(path) };
      if (cache.size >= CACHE_MAX) cache.clear();
      cache.set(path, hit);
    }
    for (const [url, link] of hit.links) if (link.title || !all.has(url)) all.set(url, link);
  }
  return all;
}
