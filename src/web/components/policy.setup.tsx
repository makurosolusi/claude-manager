import { useId, useState } from "react";
import { CopyButton } from "@/components/agent.copy.tsx";
import { Button } from "@/components/ui/button.tsx";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { button: "Show the set-up command", hide: "Hide the set-up command", step: "The dashboard can't set it up by itself. Run this once in a terminal, then reload this page:", copy: "Copy the set-up command" },
  { button: "Tampilkan perintah penyiapan", hide: "Sembunyikan perintah penyiapan", step: "Dashboard tidak bisa menyiapkannya sendiri. Jalankan ini sekali di terminal, lalu muat ulang halaman ini:", copy: "Salin perintah penyiapan" },
);

const SETUP_COMMAND = "claude-manager install";

/** Why the presets can't be used yet, with the set-up step one click away. The dashboard has no verb that installs. */
export function PolicySetup({ reason }: { reason: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const t = SAY();
  return (
    <div className="flex flex-col items-start gap-2 text-sm">
      <p className="text-muted-foreground">{reason}</p>
      <Button variant="outline" size="sm" className="max-sm:min-h-11" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>{open ? t.hide : t.button}</Button>
      <div id={id} hidden={!open} className="flex flex-col gap-1">
        <p className="text-muted-foreground">{t.step}</p>
        <div className="flex items-center gap-1">
          <code className="rounded-md bg-muted px-2 py-1 font-mono break-all">{SETUP_COMMAND}</code>
          <CopyButton text={SETUP_COMMAND} label={t.copy} />
        </div>
      </div>
    </div>
  );
}
