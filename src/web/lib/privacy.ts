import { ApiWriteError } from "@/lib/api.write.ts";

/** Tooltip of the privacy switch. */
export const PRIVACY_HINT = "Privacy mode: hides machine details for screenshots.";
/** Shown where privacy mode withholds data. */
export const PRIVACY_HIDDEN = "Hidden in privacy mode";

/** "Couldn't change privacy mode. <reason>. Try again." for a failed switch. */
export function privacyError(err: unknown): string {
  const why = err instanceof ApiWriteError ? err.serverMessage : err instanceof Error ? err.message : String(err);
  return `Couldn't change privacy mode. ${why.replace(/\.$/, "")}. Try again.`;
}
