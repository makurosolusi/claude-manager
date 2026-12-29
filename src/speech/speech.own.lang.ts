import { managersSettings } from "../config/config.managers.ts";
import type { Config } from "../config/config.store.ts";
import { pickLang } from "../telegram/telegram.lang.ts";
import { otherLanguage } from "./speech.languages.ts";
import { machineLang } from "./speech.machine.lang.ts";

/** The language the owner himself speaks, for this computer, which can't detect one: what he said, else what his computer is set to. */
export function ownLang(c: Config): string {
  const owner = managersSettings(c).settings.ownerLanguage;
  return owner?.trim() ? otherLanguage(owner) ?? pickLang(owner, "") : machineLang();
}
