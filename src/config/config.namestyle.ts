import { managersSettings } from "./config.managers.ts";
import { loadConfigSync } from "./config.store.ts";

/** Which pool new generated names (manager call names, terminal names) come from. */
export type NameStyle = "en" | "id";
export const NAME_STYLES: readonly NameStyle[] = ["en", "id"];

/** The configured name style, read when a name is made (so a change applies without a restart); English when the config cannot be read. */
export function configNameStyle(): NameStyle {
  try {
    return managersSettings(loadConfigSync()).settings.nameStyle;
  } catch (err) {
    console.warn(`names: read nameStyle: ${(err as Error).message}; using English names`);
    return "en";
  }
}
