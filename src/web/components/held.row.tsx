import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { keepHeld, sendHeld, useHeld, type HeldRow as Held } from "@/lib/held.client.ts";
import { words } from "../../lang/lang.ts";

// Words that were heard and not sent (T-2469), above a voice order's row: what was heard, and Send. Where this row is not on
// screen the companion's balloon shows the same words (companion.balloon.tsx).

const SAY = words(
  { label: "Heard, not sent", hint: "Heard, not sent. Say it again to send.", send: "Send" },
  { label: "Terdengar, tidak dikirim", hint: "Terdengar, tidak dikirim. Ulangi untuk mengirim.", send: "Kirim" },
);
export const heldLabel = (): string => SAY().label;

/** Marks the row in a chat. */
export const HELD_ROW_ATTR = "data-held-row";
const FADE_MS = 160;

/** The pointer or the focus on an element with these props keeps the words. */
export function useKeepHeld() {
  // An element that goes away under the pointer gets no leave event.
  useEffect(() => () => { keepHeld("pointer", false); keepHeld("focus", false); }, []);
  return {
    onPointerEnter: () => keepHeld("pointer", true), onPointerLeave: () => keepHeld("pointer", false),
    onFocus: () => keepHeld("focus", true), onBlur: () => keepHeld("focus", false),
  };
}

export function HeldSend({ row }: { row: Held }) {
  return <Button type="button" variant="outline" size="sm" onClick={() => sendHeld(row.managerId)} className="flex-none text-foreground max-sm:h-11">{SAY().send}</Button>;
}

export function HeldRowView({ row, leaving = false }: { row: Held; leaving?: boolean }) {
  const t = SAY();
  const keep = useKeepHeld();
  return (
    <section aria-label={t.label} inert={leaving} {...{ [HELD_ROW_ATTR]: "" }} {...keep}
      className={`flex min-w-0 items-start gap-2 px-4 pt-3 text-xs text-muted-foreground transition-opacity duration-150 motion-reduce:transition-none starting:opacity-0 ${leaving ? "opacity-0" : ""}`}>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="truncate text-sm text-foreground" title={row.text}>{row.text}</p>
        <p role="status" aria-live="polite" className="min-w-0 break-words">{t.hint}</p>
      </div>
      <HeldSend row={row} />
    </section>
  );
}

/** The held words of `managerId`'s chat. Keeps the last row drawn while it fades out. */
function Fading({ managerId }: { managerId: string }) {
  const held = useHeld(managerId);
  const [last, setLast] = useState(held);
  if (held && held !== last) setLast(held);
  const leaving = !held && !!last;
  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(() => setLast(null), FADE_MS);
    return () => clearTimeout(t);
  }, [leaving]);
  const shown = held ?? last;
  return shown ? <HeldRowView row={shown} leaving={leaving} /> : null;
}

export const HeldRow = ({ managerId }: { managerId: string }) => <Fading key={managerId} managerId={managerId} />;
