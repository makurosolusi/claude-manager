import { useState } from "react";
import { Square, TriangleAlert } from "lucide-react";
import { Mark } from "@/components/workspace.dock.marks.tsx";
import { TAP, TAP_ROW } from "@/components/card.actions.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { call, whyOf } from "@/lib/managers.client.ts";
import { COULDNT } from "@/lib/workspace.dock.read.ts";
import { words } from "../../lang/lang.ts";

export const STOP_SAY = words(
  {
    stopping: (name: string) => `stop ${name}`, ask: (name: string) => `Stop ${name}?`, retry: "Try again", stop: "Stop", cancel: "Cancel", stopOf: (name: string) => `Stop ${name}`,
  },
  {
    stopping: (name) => `menghentikan ${name}`, ask: (name) => `Hentikan ${name}?`, retry: "Coba lagi", stop: "Hentikan", cancel: "Tidak jadi", stopOf: (name) => `Hentikan ${name}`,
  },
);

export const SESSIONS = "/api/browser/sessions";

/** Stops one browser (ours or detected); null when it worked, else the owner's words, e.g. a 409 refusal with the server's reason. */
export async function requestStop(id: string, name: string, send: typeof call = call): Promise<string | null> {
  try {
    await send("DELETE", `${SESSIONS}/${encodeURIComponent(id)}`);
    return null;
  } catch (e) {
    return COULDNT()(STOP_SAY().stopping(name), whyOf(e));
  }
}

/** The inline "Stop X?" question; a refusal (409) shows its reason as the server wrote it. */
export function StopConfirm({ id, name, onStopped, onCancel }: { id: string; name: string; onStopped: () => void; onCancel: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stop = async () => {
    setBusy(true);
    const failed = await requestStop(id, name);
    setBusy(false);
    setError(failed);
    if (!failed) onStopped();
  };
  const t = STOP_SAY();
  return (
    <div className="flex w-full flex-col gap-1.5">
      {error && <p role="alert" className="text-xs text-tone-danger-fg"><Mark icon={TriangleAlert} />{error}</p>}
      <div className={cn("flex flex-wrap items-center gap-2 text-xs", TAP_ROW)}>
        <span className="min-w-0 break-words">{t.ask(name)}</span>
        <Button size="xs" variant="destructive" className={TAP} disabled={busy} onClick={() => void stop()}>{error ? t.retry : t.stop}</Button>
        <Button size="xs" variant="ghost" className={TAP} disabled={busy} onClick={onCancel}>{t.cancel}</Button>
      </div>
    </div>
  );
}

/** Stop as a square icon that turns to the danger tone on hover; it opens the inline question. */
export function StopIcon({ name, onClick, className, disabled }: { name: string; onClick: () => void; className?: string; disabled?: boolean }) {
  return (
    <Button size="icon-xs" variant="ghost" disabled={disabled} title={STOP_SAY().stop} aria-label={STOP_SAY().stopOf(name)} onClick={onClick}
      className={cn("text-muted-foreground hover:bg-tone-danger-bg hover:text-tone-danger-fg", className, TAP)}><Square aria-hidden className="size-3 fill-current" /></Button>
  );
}
