import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button.tsx";
import { keepHeld, sendHeld, useHeld, type HeldRow as Held } from "@/lib/held.client.ts";
import { useVoiceOrders } from "@/lib/quick.past.ts";
import { words } from "../../lang/lang.ts";

// Words that were heard and not sent (T-2469), where a voice order's row stands: what was heard, and Send.

const SAY = words(
  { label: "Heard, not sent", hint: "Heard, not sent. Say it again to send.", send: "Send" },
  { label: "Terdengar, tidak dikirim", hint: "Terdengar, tidak dikirim. Ulangi untuk mengirim.", send: "Kirim" },
);
export const heldLabel = (): string => SAY().label;

const FADE_MS = 160;

export function HeldRowView({ row, leaving = false }: { row: Held; leaving?: boolean }) {
  const t = SAY();
  // A row that goes away under the pointer gets no leave event.
  useEffect(() => () => { keepHeld("pointer", false); keepHeld("focus", false); }, []);
  return (
    <section aria-label={t.label} inert={leaving}
      onPointerEnter={() => keepHeld("pointer", true)} onPointerLeave={() => keepHeld("pointer", false)}
      onFocus={() => keepHeld("focus", true)} onBlur={() => keepHeld("focus", false)}
      className={`flex min-w-0 items-start gap-2 px-4 pt-3 text-xs text-muted-foreground transition-opacity duration-150 motion-reduce:transition-none starting:opacity-0 ${leaving ? "opacity-0" : ""}`}>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="truncate text-sm text-foreground" title={row.text}>{row.text}</p>
        <p role="status" aria-live="polite" className="min-w-0 break-words">{t.hint}</p>
      </div>
      <Button type="button" variant="outline" size="sm" onClick={() => sendHeld(row.managerId)} className="flex-none text-foreground max-sm:h-11">{t.send}</Button>
    </section>
  );
}

/** Keeps the last row drawn while it fades out. */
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

/** The held words of `managerId`'s chat; not while a voice order runs there, whose row has that place. */
export function HeldRow({ managerId }: { managerId: string }) {
  const order = useVoiceOrders(managerId).row;
  return order && !order.end ? null : <Fading key={managerId} managerId={managerId} />;
}
