import { getSession, loadSession } from "./api.write.ts";
import { uploadFile } from "./workspace.attach.ts";
import { mentionToken } from "./workspace.mention.ts";
import { words } from "../../lang/lang.ts";

// A message that is too long goes along as a file of the project. The box keeps the text until the file is saved; then it holds the
// file's `@path`, which a saved draft keeps too.

const FILE_NAME = "long-message.md";
const SAY = words(
  { unmentionable: (path: string | null) => `The file was saved, but its name cannot be mentioned: ${path ?? "none was given"}` },
  { unmentionable: (path) => `File tersimpan, tapi namanya tidak bisa disebut: ${path ?? "tidak ada nama"}` },
);

/** How many characters at the end of `text` do not fit in `max` bytes, the host's limit; 0 when all of it fits. */
export function charsOver(text: string, max: number): number {
  if (text.length * 3 <= max) return 0; // no character of a string takes more than 3 bytes per UTF-16 unit
  return text.length - new TextEncoder().encodeInto(text, new Uint8Array(max)).read;
}

/** Saves `text` in the project (its uploads folder) and resolves with the mention that stands for it. */
export async function textToFile(text: string, rootId: string): Promise<string> {
  const { token } = getSession() ?? (await loadSession());
  const { path } = await uploadFile(new File([text], FILE_NAME, { type: "text/markdown" }), { rootId }, token ?? "", () => {});
  const mention = path ? mentionToken(path) : null;
  if (!mention) throw new Error(SAY().unmentionable(path ?? null));
  return mention;
}

/**
 * Saves the largest of `cards` as files, one by one, while `over` says the message with those `left` and the mentions so far is
 * too long. A save that fails rejects: nothing of the message may go then.
 */
export async function fileLargest<C extends { text: string }>(cards: readonly C[], over: (mentions: readonly string[], left: readonly C[]) => boolean, save: (text: string) => Promise<string>): Promise<{ mentions: string[]; filed: C[] }> {
  const mentions: string[] = [], filed: C[] = [];
  let left = cards;
  while (left.length && over(mentions, left)) {
    const big = left.reduce((a, b) => (b.text.length > a.text.length ? b : a));
    mentions.push(await save(big.text));
    filed.push(big);
    left = left.filter((c) => c !== big);
  }
  return { mentions, filed };
}

/** The box after its text `long` became `mention`: what was typed behind it since stays; null when `long` is no longer there. */
export const withTextFile = (cur: string, long: string, mention: string): string | null => (cur.startsWith(long) ? `${mention}${cur.slice(long.length).trimStart()}` : null);
