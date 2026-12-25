import { words } from "../../lang/lang.ts";
import { getJson } from "@/lib/api.client.ts";
import { dismissedMark } from "@/lib/dismissed.ts";
import { CONFIG_PATH, putSetting, type ConfigView, type SettingChange } from "@/lib/settings.client.ts";

// The one-time question how managers should address the owner (the settings ownerAddress and ownerName).

export const ADDRESS_WORDS = words(
  { ask: "What should your managers call you?", titles: [] as readonly string[], none: "Just 'you'", name: "Your first name", save: "Save", saved: (as: string) => (as ? `Saved: ${as}.` : "Saved."), undo: "Undo", failed: "Couldn't save it" },
  { ask: "Anda ingin dipanggil apa?", titles: ["Pak", "Bu", "Mas", "Mbak", "Kak"], none: "Cukup Anda", name: "Nama panggilan Anda", save: "Simpan", saved: (as: string) => (as ? `Tersimpan: ${as}.` : "Tersimpan."), undo: "Batalkan", failed: "Belum tersimpan" },
);

/** The saved value of "no title" (config.managers.ts isNoTitle; that module can't be bundled for the page). */
export const NO_TITLE = "you";

/** "Not now": he closed the card. Nothing is saved; this browser never shows it again. */
export const addressDismissed = dismissedMark("browser", "cm-address-card");

/** True while neither the title nor the name is known (he may have told a manager one of them) and this page may save them. */
export function shouldAsk(view: ConfigView | undefined): boolean {
  const rows = view?.settings.filter((r) => r.key === "ownerAddress" || r.key === "ownerName") ?? [];
  return rows.length === 2 && rows.every((r) => r.value === null && !r.hidden && !r.lock);
}

export interface Saved {
  /** What he chose, for the thanks line. */ as: string;
  /** Puts back what stood before. */ undo: [string, SettingChange][];
}

/** Writes the settings one after the other, each on the etag the one before left. */
async function write(changes: readonly [string, SettingChange][]): Promise<ConfigView> {
  let view = await getJson<ConfigView>(CONFIG_PATH);
  for (const [key, change] of changes) view = await putSetting(key, change, view.etag);
  return view;
}

/** Saves a title (NO_TITLE for none) and/or the name; an empty one is left as it was. */
export async function saveAddress(title: string | null, name: string): Promise<Saved> {
  const called = name.trim();
  const changes: [string, SettingChange][] = [];
  if (called) changes.push(["ownerName", { value: called }]);
  if (title) changes.push(["ownerAddress", { value: title }]);
  const before = await getJson<ConfigView>(CONFIG_PATH);
  const undo = changes.map(([key]): [string, SettingChange] => {
    const old = before.settings.find((r) => r.key === key)?.value;
    return [key, typeof old === "string" ? { value: old } : { reset: true }];
  });
  await write(changes);
  return { as: [title === NO_TITLE ? "" : title, called].filter(Boolean).join(" "), undo };
}

export const undoAddress = (saved: Saved): Promise<ConfigView> => write(saved.undo);
