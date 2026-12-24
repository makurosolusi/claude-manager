import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { sendJson } from "@/lib/api.write.ts";
import { PRIVACY_HINT, privacyError } from "@/lib/privacy.ts";
import { clearView } from "@/lib/view.store.ts";

/** Top-bar chip shown while privacy mode is on; icon-only on phones. */
export function PrivacyChip({ on }: { on: boolean }) {
  if (!on) return null;
  return (
    <span title="Machine details are hidden for screenshots." className="inline-flex h-5 items-center gap-1 rounded-sm border border-tone-neutral-border bg-tone-neutral-bg px-1.5 text-xs font-medium whitespace-nowrap text-tone-neutral-fg">
      <EyeOff aria-hidden className="size-3.5 shrink-0" />
      <span className="max-sm:sr-only">Privacy mode</span>
    </span>
  );
}

/** Top-bar switch for privacy mode. The server withholds the data, so the page reloads after a change to refetch everything. */
export function PrivacyToggle({ on }: { on: boolean }) {
  const canWrite = useWriteStatus().status === "write";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const Icon = on ? EyeOff : Eye;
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
  return (
    <>
      <button
        type="button"
        aria-pressed={on}
        aria-label={on ? "Turn off privacy mode" : "Turn on privacy mode"}
        title={error ?? (canWrite ? PRIVACY_HINT : `${PRIVACY_HINT} Restart without --read-only to change it here.`)}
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
