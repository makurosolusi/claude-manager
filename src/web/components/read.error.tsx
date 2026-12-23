import { words } from "../../lang/lang.ts";
import { Button } from "@/components/ui/button.tsx";

const SAY = words(
  { couldnt: (what: string) => `Couldn't ${what}.`, retry: "Try again", details: "Details" },
  { couldnt: (what) => `Tidak bisa ${what}.`, retry: "Coba lagi", details: "Rincian" },
);

/** A read or action that failed: plain words, the technical text behind "Details", and Try again when there is one. */
export function ReadError({ what, detail, onRetry }: { what: string; detail: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-tone-danger-fg">
      <span>{SAY().couldnt(what)}</span>
      {onRetry && <Button size="sm" variant="outline" className="max-sm:h-11" onClick={onRetry}>{SAY().retry}</Button>}
      <details className="w-full min-w-0">
        <summary className="cursor-pointer text-muted-foreground max-sm:min-h-11">{SAY().details}</summary>
        <p className="break-words text-muted-foreground">{detail}</p>
      </details>
    </div>
  );
}
