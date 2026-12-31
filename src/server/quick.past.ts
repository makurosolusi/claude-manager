import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir } from "../app.paths.ts";
import type { QuickPast } from "../voice/quick.types.ts";
import { errorText } from "./desktop.deps.ts";
import { atomicWrite } from "./workspace.atomic.ts";

// Ended voice orders his chat shows later, those no message with his words told of (QuickPast). His words are kept as he said
// them, like any message of his; only the text the steps type is left out, and never reaches the file.

export const quickPastFile = (): string => join(appDir(), "voice-orders.json");
const PER_CHAT = 50, CHATS = 50;
const FILE_MODE = 0o600, DIR_MODE = 0o700;

// Words and quotes as desktop.steps.ts splits a line; here each word stays as written, to put the line together again.
const WORD = /\s*(?:((?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s"'])+)|(["']))/y;
const KINDS = new Set(["button", "link", "field", "checkbox", "radio", "menu", "tab", "row", "image", "text"]);
const LEFT_OUT = '"…"';

/** null when a quote is left open. */
function split(line: string): string[] | null {
  const found: string[] = [];
  WORD.lastIndex = 0;
  for (let m = WORD.exec(line); m; m = WORD.exec(line)) {
    if (m[2]) return null;
    found.push(m[1]!);
  }
  return found;
}

/** A step line without the text it types; one that is not clearly read keeps only its verb. */
export function withoutTyped(line: string): string {
  const verbOnly = /^\s*([a-z]*)/i.exec(line)![1]!;
  const all = split(line);
  if (!all?.length || /["']/.test(all[0]!)) return verbOnly;
  const verb = all[0]!;
  if (verb !== "type" && verb !== "fill") return line;
  // Where the typed text stands: fill has its target first, with a kind before it and #n after it.
  let at = 1;
  if (verb === "fill") {
    if (KINDS.has(all[at]!)) at++;
    at++;
    if (/^#\d+$/.test(all[at] ?? "")) at++;
  }
  const after = all.slice(at + 1);
  const flagged = all.some((w) => w.startsWith("--"));
  if (flagged || at >= all.length || (after.length && after[0] !== "in")) return verb;
  return [...all.slice(0, at), LEFT_OUT, ...after].join(" ");
}

const isText = (v: unknown): v is string => typeof v === "string";
function isPast(v: unknown): v is QuickPast {
  const o = v as Partial<QuickPast> | null;
  return !!o && isText(o.page) && typeof o.turn === "number" && isText(o.at) && isText(o.words) && isText(o.mac)
    && (o.end === "done" || o.end === "stopped" || o.end === "handed") && Array.isArray(o.did) && Array.isArray(o.unsure);
}

/** A stored program name that is no text is dropped, not the order. */
function withApp({ app, ...item }: QuickPast): QuickPast {
  return isText(app) ? { ...item, app } : item;
}

const byAge = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export type QuickPastStore = ReturnType<typeof createQuickPast>;

export function createQuickPast(d: { file: string; log(line: string): void }) {
  let held: Map<string, QuickPast[]> | null = null;

  function load(): Map<string, QuickPast[]> {
    if (held) return held;
    held = new Map();
    try {
      const all = JSON.parse(readFileSync(d.file, "utf8")) as unknown;
      for (const [id, items] of Object.entries(all ?? {})) if (Array.isArray(items)) held.set(id, items.filter(isPast).map(withApp));
    } catch (err) {
      // Not the error's text: a parse error may quote what he said.
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") d.log(`quick past: reading the voice orders (${code ?? (err as Error).name}); starting empty`);
    }
    return held;
  }

  function save(chats: Map<string, QuickPast[]>): void {
    try {
      mkdirSync(dirname(d.file), { recursive: true, mode: DIR_MODE });
      atomicWrite(d.file, new TextEncoder().encode(JSON.stringify(Object.fromEntries(chats))), { mode: FILE_MODE });
    } catch (err) {
      d.log(`quick past: saving the voice orders: ${errorText(err)}`);
    }
  }

  const others = (list: QuickPast[], page: string, turn: number) => list.filter((x) => x.page !== page || x.turn !== turn);

  return {
    keep(managerId: string, item: QuickPast): void {
      const chats = load();
      const clean: QuickPast = {
        ...item,
        did: item.did.map(withoutTyped),
        unsure: item.unsure.map(withoutTyped),
        ...(item.about ? { about: withoutTyped(item.about) } : {}),
      };
      const list = [...others(chats.get(managerId) ?? [], item.page, item.turn), clean].sort((a, b) => byAge(a.at, b.at));
      chats.set(managerId, list.slice(-PER_CHAT));
      const newest = (items: QuickPast[]) => items.at(-1)?.at ?? "";
      const oldestFirst = [...chats].sort((a, b) => byAge(newest(a[1]), newest(b[1])));
      for (const [id] of oldestFirst.slice(0, Math.max(0, chats.size - CHATS))) chats.delete(id);
      save(chats);
    },
    /** His final words for a kept order; nothing kept under this page and turn, nothing done. */
    reword(managerId: string, page: string, turn: number, words: string): void {
      const chats = load();
      const item = chats.get(managerId)?.find((x) => x.page === page && x.turn === turn);
      if (!item || item.words === words) return;
      item.words = words;
      save(chats);
    },
    drop(managerId: string, page: string, turn: number): void {
      const chats = load();
      const list = chats.get(managerId) ?? [];
      const rest = others(list, page, turn);
      if (rest.length === list.length) return;
      if (rest.length) chats.set(managerId, rest);
      else chats.delete(managerId);
      save(chats);
    },
    list: (managerId: string): QuickPast[] => [...(load().get(managerId) ?? [])],
  };
}
