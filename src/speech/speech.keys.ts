import type { Config } from "../config/config.store.ts";
import { localHere } from "./local/local.here.ts";
import { NO_KEY, SPEECH_PROVIDERS } from "./speech.catalog.ts";
import { customOpen } from "./speech.config.ts";
import type { SpeechProviderId } from "./speech.types.ts";

/**
 * The key `id` is called with: the saved one, or NO_KEY where none is needed (this computer, Custom with speech.customOpen). Null = it
 * can't be called; a vault that can't be read counts as no key. With `{}` as config Custom answers its saved key only.
 */
export async function providerKey(id: SpeechProviderId, c: Pick<Config, "speech">, read: (name: string) => Promise<string | null>): Promise<string | null> {
  const name = SPEECH_PROVIDERS[id].keyName;
  if (name === null) return localHere() ? NO_KEY : null;
  const saved = await read(name).catch(() => null);
  return saved || (id === "server" && customOpen(c) ? NO_KEY : null);
}
