import { useEffect, useLayoutEffect, useRef, type ClipboardEvent, type RefObject } from "react";
import { isLongPaste } from "../../attachments/pasted.text.ts";
import { markInsertion, pictureMark, pictureWord, withoutPicture, type PictureWord } from "../../attachments/picture.marks.ts";
import { getJson } from "./api.client.ts";
import { CONFIG_PATH, type ConfigView } from "./settings.client.ts";
import type { Attachment, useAttachments } from "./workspace.attach.ts";

// Keeps the marks in the message box in step with the pictures above it: a new picture puts its mark at the cursor, a removed
// one takes its marks along and moves the later numbers up.

/** Known once the settings were read; kept for the next box, which reads them again. */
let word: PictureWord = "Image";
function useWord(): void {
  useEffect(() => {
    getJson<ConfigView>(CONFIG_PATH).then(
      (c) => { const v = c.settings.find((r) => r.key === "ownerLanguage")?.value; word = pictureWord(typeof v === "string" ? v : null); },
      (e: unknown) => console.warn(`picture marks: the language setting could not be read, using "${word}": ${(e as Error).message}`),
    );
  }, []);
}

/** The words pasted along with files; a file manager also puts the files' own names there, which are no words. */
export function pastedWords(text: string, files: readonly Pick<File, "name">[]): string {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.every((l) => files.some((f) => f.name && (l === f.name || l.endsWith(`/${f.name}`) || l.endsWith(`\\${f.name}`)))) ? "" : text;
}

/** The numbers of the pictures whose upload failed since `before` (status by key). */
export function failedNumbers(items: readonly Attachment[], before: ReadonlyMap<string, Attachment["status"]>): number[] {
  return items.filter((a) => a.image).flatMap((a, i) => (a.status === "error" && before.get(a.key) === "uploading" ? [i + 1] : []));
}

interface Box {
  box: RefObject<HTMLTextAreaElement | null>;
  text: string;
  setText: (text: string) => void;
  /** Dictated words are shown after the text: the box holds more than `text`. */
  dictating: boolean;
  attach: Pick<ReturnType<typeof useAttachments>, "items" | "add" | "remove">;
  /** A paste too long for the box: it becomes a card instead. */
  onLongPaste?: (text: string) => void;
}

export function usePictureMarks({ box, text, setText, dictating, attach, onLongPaste }: Box) {
  useWord();
  const cur = useRef(text);
  cur.current = text;
  const composing = useRef(false);
  /** The owner has been in the box: its cursor is his. Before that a mark goes to the end of a restored draft. */
  const entered = useRef(false);
  const place = useRef<{ caret: number; top: number } | null>(null);
  // A value set from code sends the cursor to the end: put it, and the scroll, back before the paint.
  useLayoutEffect(() => {
    const [el, p] = [box.current, place.current];
    place.current = null;
    if (!el || !p) return;
    el.setSelectionRange(p.caret, p.caret);
    el.scrollTop = p.top;
  }, [text]);
  const write = (next: string, caret: number) => {
    if (next === cur.current) return;
    cur.current = next;
    place.current = { caret, top: box.current?.scrollTop ?? 0 };
    setText(next);
  };

  /** Puts `marks` (after `words`) at the cursor; `over` replaces the selection, as a paste does. */
  const put = (marks: readonly string[], words = "", over = false): void => {
    const el = box.current;
    if (!el || (!marks.length && !words)) return;
    if (composing.current) { el.addEventListener("compositionend", () => setTimeout(() => put(marks, words, over)), { once: true }); return; } // never into a half-typed character
    const now = dictating ? cur.current : el.value;
    const end = entered.current ? Math.min(el.selectionEnd, now.length) : now.length;
    const start = over ? Math.min(el.selectionStart, end) : end;
    const piece = markInsertion(now, start, end, marks, words);
    el.focus({ preventScroll: true });
    if (!dictating && document.activeElement === el) {
      el.setSelectionRange(start, end);
      if (document.execCommand("insertText", false, piece)) return; // as if typed: undo, cursor and scroll stay the browser's
    }
    write(`${now.slice(0, start)}${piece}${now.slice(end)}`, start + piece.length);
  };
  const drop = (n: number, count: number, renumber: boolean) => {
    const caret = box.current?.selectionEnd ?? 0;
    write(withoutPicture(cur.current, n, count, renumber), withoutPicture(cur.current.slice(0, caret), n, count, renumber).length);
  };

  /** Takes the selected words out, as a paste over them does. */
  const cut = (): void => {
    const el = box.current;
    const [start, end] = [el?.selectionStart ?? 0, Math.min(el?.selectionEnd ?? 0, cur.current.length)];
    if (!el || end <= start) return;
    if (!dictating && document.activeElement === el && document.execCommand("delete")) return; // undo brings them back
    write(`${cur.current.slice(0, start)}${cur.current.slice(end)}`, start);
  };

  // An upload that failed keeps its chip and number until removed, but leaves no mark.
  const before = useRef<ReadonlyMap<string, Attachment["status"]>>(new Map());
  useEffect(() => {
    const count = attach.items.filter((a) => a.image).length;
    for (const n of failedNumbers(attach.items, before.current)) drop(n, count, false);
    before.current = new Map(attach.items.map((a) => [a.key, a.status]));
  }, [attach.items]);

  /** Returns the numbers the taken pictures got. */
  const add = (files: readonly File[], words = "", over = false): number[] => {
    const numbers = attach.add(files);
    put(numbers.map((n) => pictureMark(n, word)), words, over);
    return numbers;
  };
  return {
    add: (files: readonly File[]) => add(files),
    insert: (n: number) => put([pictureMark(n, word)]),
    remove: (key: string) => {
      const pictures = attach.items.filter((a) => a.image);
      const n = pictures.findIndex((a) => a.key === key) + 1;
      attach.remove(key);
      if (n) drop(n, pictures.length, true);
    },
    onPaste: (e: ClipboardEvent) => {
      const files = [...e.clipboardData.files];
      if (files.length === 0) {
        const long = onLongPaste ? e.clipboardData.getData("text/plain") : "";
        if (!isLongPaste(long)) return;
        e.preventDefault();
        cut();
        onLongPaste!(long);
        return;
      }
      e.preventDefault();
      add(files, pastedWords(e.clipboardData.getData("text/plain"), files), true);
    },
    onFocus: () => { entered.current = true; },
    onCompositionStart: () => { composing.current = true; },
    onCompositionEnd: () => { composing.current = false; },
  };
}
