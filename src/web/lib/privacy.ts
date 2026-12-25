import { ApiWriteError } from "@/lib/api.write.ts";
import { useApi } from "@/lib/api.client.ts";
import { words } from "../../lang/lang.ts";

/** Privacy mode on this dashboard (false until `/api/privacy` answers, so paths stay hidden only once known to be hidden: callers hide while `undefined`). */
export const usePrivacy = (tick = 0): boolean | undefined => useApi<{ on: boolean }>("/api/privacy", {}, tick).data?.on;

/** Tooltip of the privacy switch. */
export const PRIVACY_HINT = "Privacy mode: hides machine details for screenshots.";

const SAY = words(
  { hidden: "Hidden in privacy mode", failed: (why: string) => `Couldn't change privacy mode. ${why}. Try again.` },
  { hidden: "Disembunyikan dalam mode privasi", failed: (why) => `Mode privasi tidak bisa diubah. ${why}. Coba lagi.` },
);

/** Shown where privacy mode withholds data. */
export const privacyHidden = (): string => SAY().hidden;

/** "Couldn't change privacy mode. <reason>. Try again." for a failed switch. */
export function privacyError(err: unknown): string {
  const why = err instanceof ApiWriteError ? err.serverMessage : err instanceof Error ? err.message : String(err);
  return SAY().failed(why.replace(/\.$/, ""));
}
