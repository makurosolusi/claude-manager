import type { ProviderView, SpeechProviderId, SpeechView } from "../../../src/web/lib/speech.client.ts";
import { provider, VIEW } from "./voice.page.fixture.ts";

// The Voice page's view with "This computer" in it, its files in any state: made-up data for the page's tests.

type Files = NonNullable<ProviderView["files"]>["listen"];
export const LOCAL_ID = "local" as const;
export const LISTEN_BYTES = 34_500_000;
export const SPEAK_BYTES = 156_200_000;
export const NO_SPACE = "Could not fetch the speech files: less than 1 GB is free on this disk, so nothing was fetched.";
export const ready = (total: number): Files => ({ state: "ready", done: total, total });
export const missing = (total: number): Files => ({ state: "missing", done: 0, total });
export const fetching = (done: number, total: number): Files => ({ state: "fetching", done, total });
export const failed = (total: number): Files => ({ state: "failed", done: 0, total, why: NO_SPACE });

/** Nobody has a key. */
export const KEYLESS: SpeechView = { ...VIEW, providers: VIEW.providers.map((p) => ({ ...p, keySaved: false, status: "needs-key" as const })), listenReady: false, speakReady: false };

/** `base` with this computer added, last in the server's list; `primary` is the owner's first choice for both roles. */
export function hereView(listen: Files, speak: Files, base: SpeechView = KEYLESS, primary: SpeechProviderId | null = null, over: Partial<ProviderView> = {}): SpeechView {
  const { address: _none, ...local } = provider({ id: LOCAL_ID, name: "This computer", keySaved: true, status: "ready", free: true, files: { listen, speak }, listen: 0, speak: 0, ...over });
  // Only the order counts: a first choice stands before this computer (0), the others after it.
  const at = (p: ProviderView, n: number | null) => (n === null ? null : p.id === primary ? -1 : n + 1);
  const others = base.providers.map((p) => ({ ...p, listen: at(p, p.listen), speak: at(p, p.speak) }));
  return { ...base, providers: [...others, local], listenReady: base.listenReady || local.can.includes("listen"), speakReady: true,
    choice: { listen: { ...base.choice!.listen, primary }, speak: { ...base.choice!.speak, primary } } };
}
/** The owner speaks a language this computer can't hear. */
export const deafView = (base?: SpeechView): SpeechView => hereView(missing(LISTEN_BYTES), ready(SPEAK_BYTES), base, null, { can: ["speak"], listen: null });
