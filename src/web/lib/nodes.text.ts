// What the Remotes page shows of a node in words. Apart from nodes.client.ts, which the opening page imports.
import type { ToneKey } from "./color.tokens.ts";
import { fmtRelative } from "./format.ts";
import { fmtBytes } from "./machine.ts";
import { REMOTES_SAY } from "./remotes.words.ts";

/** The Claude sign-in as shown: null means the node could not say (not readable over ssh), which is Unknown and never "not signed in". */
export function signInView(signedIn: boolean | null | undefined): { text: string; tone: ToneKey } {
  const say = REMOTES_SAY();
  if (signedIn == null) return { text: say.unknown, tone: "neutral" };
  return signedIn ? { text: say.signedIn, tone: "success" } : { text: say.signedOut, tone: "warning" };
}

/** Free disk as "12.3 GB", or "Not reported" when the node did not say. */
export const diskText = (bytes: number | null | undefined): string => (bytes == null ? REMOTES_SAY().notSaid : fmtBytes(bytes));

/** "5m ago", or "never" for a node not seen yet. */
export const seenText = (ms: number | null, now: number): string => (ms == null ? REMOTES_SAY().never : fmtRelative(new Date(ms).toISOString(), now));
