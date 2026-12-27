import { managersSettings } from "./config.managers.ts";
import { loadConfigSync } from "./config.store.ts";

/** Which names are generated: people's names for managers (terminals get English fruit), or animals and fruit in English or Indonesian. */
export type NameStyle = "people" | "en" | "id";
export const NAME_STYLES: readonly NameStyle[] = ["people", "en", "id"];

/** The configured name style, read when a name is made (so a change applies without a restart); "people" when the config cannot be read. */
export function configNameStyle(): NameStyle {
  try {
    return managersSettings(loadConfigSync()).settings.nameStyle;
  } catch (err) {
    console.warn(`names: read nameStyle: ${(err as Error).message}; using the default names`);
    return "people";
  }
}
