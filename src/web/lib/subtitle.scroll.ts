// Finding the message a spoken clip reads in the chat (T-848), so the chat can follow the voice and a click on the subtitle can show it.
// The clip's text is the cleaned spoken form of the message, so its first or last few words are looked for in the rendered text.

/** Words of the clip compared with the chat's text. */
const PROBE_WORDS = 5;
/** After the owner scrolls the chat by hand, the voice leaves the scroll alone this long. */
export const MANUAL_HOLD_MS = 5000;
/** How long a message shown from the subtitle stays tinted. */
export const FLASH_MS = 1200;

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

/** The block (paragraph, list item) of the chat that the clip reads; the latest reply when the words are not found. */
export function findSpoken(box: ParentNode, clipText: string): HTMLElement | null {
  const items = [...box.querySelectorAll<HTMLElement>('ol[data-select-source="chat"] > li')]; // workspace.chat.tsx
  const i = spokenIndex(items.map((e) => e.textContent ?? ""), clipText);
  if (i < 0) return box.querySelector<HTMLElement>("li[data-last]") ?? items.at(-1) ?? null;
  const item = items[i]!;
  const blocks = [...item.querySelectorAll<HTMLElement>("p, li, h1, h2, h3, h4, blockquote, td")];
  const j = spokenIndex(blocks.map((e) => e.textContent ?? ""), clipText);
  return j >= 0 ? blocks[j]! : item;
}

/** A soft tint on the message that fades out; a plain tint for a moment under reduced motion. */
export function flash(el: HTMLElement, reduced: boolean): void {
  const tint = "var(--tone-info-bg)";
  if (!reduced && typeof el.animate === "function") {
    el.animate([{ backgroundColor: tint }, { backgroundColor: "transparent" }], { duration: FLASH_MS, easing: "ease-out" });
    return;
  }
  el.style.backgroundColor = tint;
  setTimeout(() => { el.style.backgroundColor = ""; }, FLASH_MS);
}
