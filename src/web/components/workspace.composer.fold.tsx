import { useCallback, useEffect,useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { PenLine } from "lucide-react";
import { COMPOSER_ID, focusComposer } from "@/components/workspace.composer.tsx";
import { FOCUS } from "@/components/workspace.header.tsx";
import { words } from "../../lang/lang.ts";
import { cn } from "@/lib/cn.ts";

const SAY = words(
  { resume: (text: string) => `Go on writing: ${text}`, write: "Write a message" },
  { resume: (text) => `Lanjutkan menulis: ${text}`, write: "Tulis pesan" },
);

const boxText = () => document.querySelector<HTMLTextAreaElement>(`#${COMPOSER_ID}`)?.value.trim() ?? "";

/** What folding does when an answer is wanted: a box he is writing in stays open. */
export const staysOpen = (focused: boolean, text: string): boolean => focused && text !== "";

/**
 * On a phone, while something in this chat waits for his answer (`wanted`), the message box is one line, so the card has the room. The box
 * stays mounted under it with all it holds. A tap opens it until the next time; so does `wake`, when something is put into the box.
 */
export function useComposerFold(wanted: boolean, wake: string) {
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  useLayoutEffect(() => {
    const said = boxText();
    setText(said);
    setOpen(wanted && staysOpen(!!box.current?.contains(document.activeElement), said));
  }, [wanted]);
  const woken = useRef(wake);
  useEffect(() => { if (woken.current !== wake) { woken.current = wake; setOpen(true); } }, [wake]);
  /** In the tap itself: a phone brings its keyboard only then. */
  const write = () => { flushSync(() => setOpen(true)); focusComposer(); };
  /** The box came onto the page later than this (the chat was still loading), with a kept draft in it. */
  const read = useCallback(() => setText(boxText()), []);
  return { box, text, folded: wanted && !open, write, read };
}

export function ComposerFold({ fold, children }: { fold: ReturnType<typeof useComposerFold>; children: ReactNode }) {
  const { folded, text, write, read } = fold;
  useLayoutEffect(read, [read]);
  const t = SAY();
  return (
    <div ref={fold.box} className="min-w-0">
      {folded && (
        <button type="button" data-composer-fold="" aria-label={text ? t.resume(text) : t.write} onClick={write} className={`flex h-11 w-full min-w-0 items-center gap-2 rounded-2xl border bg-card px-4 text-left text-base text-muted-foreground shadow-sm ${FOCUS}`}>
          <PenLine aria-hidden className="size-4 flex-none" /><span className="min-w-0 truncate">{text || t.write}</span>
        </button>
      )}
      {/* Out of sight but laid out, so the box keeps its height and what he wrote. */}
      <div inert={folded} className={folded ? cn("invisible h-0 overflow-hidden") : undefined}>{children}</div>
    </div>
  );
}
