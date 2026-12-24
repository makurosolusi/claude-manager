import { words } from "../../lang/lang.ts";

const SAY = words({ failed: "Could not copy from the page." }, { failed: "Tidak bisa menyalin dari halaman." });

/** The English text shown when the page's text could not be put on the clipboard. */
export const COPY_FAILED = SAY("en").failed;
/** The same in the owner's language, read at render time. */
export const copyFailed = (): string => SAY().failed;

/** The parts of the browser clipboard this uses; tests pass a fake. */
export interface ClipboardLike {
  /** `never[]`: the real clipboard takes ClipboardItem[], a test fake takes anything. */
  write?: (items: never[]) => Promise<void>;
  writeText?: (text: string) => Promise<void>;
}

/** The page had no selected text: not a failure, just nothing to copy. */
class NothingSelected extends Error {}

type ItemCtor = new (items: Record<string, Promise<Blob>>) => unknown;

/**
 * Puts the page's text on the owner's clipboard. Call it inside the key press, before `text` arrives: a ClipboardItem built from
 * a promise keeps the user gesture alive while the answer travels. Without ClipboardItem, or if that write is refused, it falls back to writeText.
 * Resolves true when the text was written.
 */
export async function writeClip(text: Promise<string>, clipboard: ClipboardLike | undefined = globalThis.navigator?.clipboard, Item: ItemCtor | undefined = (globalThis as { ClipboardItem?: ItemCtor }).ClipboardItem): Promise<boolean> {
  if (!clipboard) { await text.catch((err: Error) => console.warn(`browser view: copy failed: ${err.message}`)); return false; }
  if (clipboard.write && Item) {
    try {
      // An empty selection must leave the owner's clipboard alone: refusing the blob aborts the write.
      await clipboard.write([new Item({ "text/plain": text.then((t) => { if (!t) throw new NothingSelected(); return new Blob([t], { type: "text/plain" }); }) }) as never]);
      return true;
    } catch (err) {
      if (err instanceof NothingSelected) return true;
      console.warn(`browser view: clipboard write was refused, trying writeText: ${(err as Error).message}`);
    }
  }
  try {
    const t = await text;
    if (t && clipboard.writeText) await clipboard.writeText(t);
    return !t || !!clipboard.writeText;
  } catch (err) {
    console.warn(`browser view: copy failed: ${(err as Error).message}`);
    return false;
  }
}
