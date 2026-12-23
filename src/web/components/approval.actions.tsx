import { useEffect, useState, type ComponentProps } from "react";
import { words } from "../../lang/lang.ts";
import { BTN } from "@/components/approval.parts.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { AlwaysUndo } from "@/lib/approval.always.ts";
import { ARM_UNTIL_MS, endsIn, pressTwice } from "@/lib/approval.sentence.ts";
import { claudeHref } from "@/lib/claude.params.ts";
import { cn } from "@/lib/cn.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";

const SAY = words(
  {
    details: "Details", again: "Press again", againFor: (label: string) => `Press again: ${label}`, ends: "Ends with this chat.",
    takeBack: (pick: boolean) => `Take it back in Settings${pick ? " (pick this project there)" : ""}`,
  },
  {
    details: "Rincian", again: "Tekan lagi", againFor: (label) => `Tekan lagi: ${label}`, ends: "Berakhir bersama chat ini.",
    takeBack: (pick) => `Cabut di Pengaturan${pick ? " (pilih proyek ini di sana)" : ""}`,
  },
);

/** What a request asks for, under the sentence that names it: whether it can be undone, and the whole of it under Details. */
export function RequestDetails({ warning, details, shown }: { warning?: string; details: string; /** Open, because the sentence does not say what it does. */ shown?: boolean }) {
  return (
    <>
      {warning && <p className="text-xs text-tone-warning-fg">{warning}</p>}
      {details && (
        <details open={shown} className="min-w-0 text-xs">
          <summary className="w-fit cursor-pointer rounded-sm text-muted-foreground outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:py-3.5">{SAY().details}</summary>
          <pre className="mt-1 max-h-40 overflow-auto rounded-md bg-muted/50 px-3 py-2 font-mono break-all whitespace-pre-wrap">{details}</pre>
        </details>
      )}
    </>
  );
}

interface PressProps extends Pick<ComponentProps<typeof Button>, "variant" | "disabled" | "title" | "size" | "className"> { label: string; /** It cannot be undone: the first press only asks for the second. */ twice: boolean; onPress: () => void }

/** Both labels take their room at once, so the refuse button beside it never moves under his finger. */
const TwoLabels = ({ first, again, armed }: { first: string; again: string; armed: boolean }) => (
  <span className="grid text-center *:[grid-area:1/1]"><span className={armed ? "invisible" : undefined}>{first}</span><span className={armed ? undefined : "invisible"}>{again}</span></span>
);

/** An answer button. One that cannot be undone turns into "Press again" at the same place, and forgets the first press after a while. */
export function PressButton({ label, twice, onPress, variant, size = "sm", className = BTN, ...rest }: PressProps) {
  const [armedAt, setArmedAt] = useState<number | null>(null);
  useEffect(() => {
    if (armedAt === null) return;
    const t = setTimeout(() => setArmedAt(null), ARM_UNTIL_MS);
    return () => clearTimeout(t);
  }, [armedAt]);
  const armed = armedAt !== null;
  const press = () => {
    if (!twice) return onPress();
    const now = Date.now();
    const does = pressTwice(armedAt, now);
    if (does === "arm") setArmedAt(now);
    else if (does === "go") { setArmedAt(null); onPress(); }
  };
  return (
    <Button type="button" size={size} {...rest} variant={armed ? "destructive" : variant} data-twice={twice || undefined} aria-label={armed ? SAY().againFor(label) : label} aria-live={twice ? "polite" : undefined} className={className} onClick={press} onBlur={armed ? () => setArmedAt(null) : undefined}>
      {twice ? <TwoLabels first={label} again={SAY().again} armed={armed} /> : label}
    </Button>
  );
}

/** "Refused by itself in 12 min", from the approval's own expiry; nothing without one. */
export function EndsLine({ expiresAt, what }: { expiresAt: string | null; what: string }) {
  const when = endsIn(expiresAt, useNow(SECOND_TICK_MS));
  return when && <p className="text-xs text-muted-foreground">{what} {when}</p>;
}

/** Where an "Always allow" is taken back: a link to the list that holds it, or that it ends with the chat. */
export function AlwaysUndoLine({ undo, cwd }: { undo: AlwaysUndo; cwd?: string }) {
  if (undo.list === null) return <p className="text-xs text-muted-foreground">{SAY().ends}</p>;
  return (
    <a href={claudeHref("settings", undo.project ? cwd : undefined, undo.list)} className={cn("inline-flex w-fit items-center rounded-sm text-xs text-muted-foreground underline underline-offset-2 outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11")}>
      {SAY().takeBack(undo.project && !cwd)}
    </a>
  );
}
