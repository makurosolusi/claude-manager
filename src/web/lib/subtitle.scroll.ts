// Finding the message a spoken clip reads in the chat (T-848), for a host that does not say which one it is. The clip's text is the
// cleaned spoken form of the message, so its first or last few words are looked for in the rendered text.

/** Words of the clip compared with the chat's text. */
const PROBE_WORDS = 5;
/** Claude's messages, not his own (workspace.chat.tsx). */
const ANSWERS = 'ol[data-select-source="chat"] > li:is([data-move], [data-mid]):not([data-mine])';

const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The clip's first and last few words, as normalized phrases. */
export function probes(text: string): string[] {
  const w = norm(text).split(" ").filter(Boolean);
  if (!w.length) return [];
  const n = Math.min(PROBE_WORDS, w.length);
  return [...new Set([w.slice(0, n).join(" "), w.slice(-n).join(" ")])];
}

/** Index of the last text holding one of the clip's phrases; -1 when none does. */
export function spokenIndex(texts: readonly string[], clipText: string): number {
  const ps = probes(clipText);
  if (!ps.length) return -1;
  for (let i = texts.length - 1; i >= 0; i--) {
    const t = ` ${norm(texts[i]!)} `;
    if (ps.some((p) => t.includes(` ${p} `))) return i;
  }
  return -1;
}

/** The message the clip reads; the latest reply when the words are not found. */
export function findSpoken(box: ParentNode, clipText: string): HTMLElement | null {
  const items = [...box.querySelectorAll<HTMLElement>(ANSWERS)];
  return items[spokenIndex(items.map((e) => e.textContent ?? ""), clipText)] ?? box.querySelector<HTMLElement>("li[data-last]") ?? items.at(-1) ?? null;
}
