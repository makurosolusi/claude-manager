import { managersSettings } from "../config/config.managers.ts";
import type { Config } from "../config/config.store.ts";
import { pickLang } from "../telegram/telegram.lang.ts";
import { otherLanguage } from "./speech.languages.ts";

/** What this computer listens for when the owner has not said his language. */
const UNSET_LANG = "id";
/** The language the owner himself speaks, for this computer, which can't detect one. */
export function ownLang(c: Config): string {
  const owner = managersSettings(c).settings.ownerLanguage;
  return owner?.trim() ? otherLanguage(owner) ?? pickLang(owner, "") : UNSET_LANG;
}
