import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { Switch } from "@/components/ui/switch.tsx";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { sendJson } from "@/lib/api.write.ts";
import { PRIVACY_HINT, privacyError } from "@/lib/privacy.ts";
import { clearView } from "@/lib/view.store.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    hidden: "Machine details are hidden for screenshots.", mode: "Privacy mode", on: "Turn on privacy mode", off: "Turn off privacy mode",
    hint: PRIVACY_HINT, readOnly: "Restart without --read-only to change it here.",
  },
  {
    hidden: "Detail mesin disembunyikan untuk screenshot.", mode: "Mode privasi", on: "Nyalakan mode privasi", off: "Matikan mode privasi",
    hint: "Mode privasi: menyembunyikan detail mesin untuk screenshot.", readOnly: "Jalankan ulang tanpa --read-only untuk mengubahnya di sini.",
  },
);

/** Top-bar chip shown while privacy mode is on; icon-only on phones. */
export function PrivacyChip({ on }: { on: boolean }) {
  if (!on) return null;
  return (
    <span title={SAY().hidden} className="inline-flex h-5 items-center gap-1 rounded-sm border border-tone-neutral-border bg-tone-neutral-bg px-1.5 text-xs font-medium whitespace-nowrap text-tone-neutral-fg">
      <EyeOff aria-hidden className="size-3.5 shrink-0" />
      <span className="max-sm:sr-only">{SAY().mode}</span>
    </span>
  );
}

/** Turns privacy mode on or off. The server withholds the data, so the page reloads after a change to refetch everything. */
function usePrivacyFlip(on: boolean) {
  const canWrite = useWriteStatus().status === "write";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const flip = async () => {
    setBusy(true);
    setError(null);
    try {
      await sendJson("PUT", "/api/privacy", { on: !on }, "*");
      if (!on) await clearView();
      location.reload();
    } catch (err) {
      setError(privacyError(err));
      setBusy(false);
    }
  };
  return { canWrite, busy, error, flip };
}

/** The same choice as a labelled switch (Settings › General). */
export function PrivacySwitch({ on }: { on: boolean | undefined }) {
  const { canWrite, busy, error, flip } = usePrivacyFlip(on === true);
  return (
    <span className="flex flex-col gap-1">
      <Switch label={SAY().mode} checked={on === true} disabled={!canWrite || on === undefined} busy={busy} showState onCheckedChange={() => void flip()} />
      {error && <span role="alert" className="text-xs text-tone-danger-fg">{error}</span>}
    </span>
  );
}

/** Top-bar switch for privacy mode. */
export function PrivacyToggle({ on }: { on: boolean }) {
  const { canWrite, busy, error, flip } = usePrivacyFlip(on);
  const Icon = on ? EyeOff : Eye;
  const t = SAY();
  return (
    <>
      <button
        type="button"
        aria-pressed={on}
        aria-label={on ? t.off : t.on}
        title={error ?? (canWrite ? t.hint : `${t.hint} ${t.readOnly}`)}
        disabled={busy || !canWrite}
        onClick={() => void flip()}
        className="inline-flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring disabled:opacity-50 sm:size-8"
      >
        <Icon aria-hidden className="size-4" />
      </button>
      {error && <span role="alert" className="sr-only">{error}</span>}
    </>
  );
}
