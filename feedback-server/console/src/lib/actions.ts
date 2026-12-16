import type { Api } from "./api.ts";
import { errorText } from "./api.ts";

export interface ToastInput { text: string; undo?: () => Promise<void>; tone?: "info" | "error" }
export type Notify = (t: ToastInput) => void;

/** Moves items to the trash and offers an Undo toast that restores exactly those ids. Returns how many moved (0 on failure, with an error toast). */
export async function trashWithUndo(api: Api, ids: number[], notify: Notify, after: () => void): Promise<number> {
  try {
    const { affected } = await api.call<{ affected: number }>("POST", "/v1/admin/items/bulk", { ids, action: "trash" });
    notify({
      text: `Moved ${affected} to the trash`,
      undo: async () => {
        await api.call("POST", "/v1/admin/items/restore", { ids });
        after();
      },
    });
    after();
    return affected;
  } catch (e) {
    notify({ text: errorText(e), tone: "error" });
    return 0;
  }
}

/** Folds the selected items into the oldest one (the lowest id); the newest text is kept. Tells the owner the result or the error. */
export async function mergeSelected(api: Api, ids: number[], notify: Notify, after: () => void): Promise<void> {
  const [into, ...rest] = [...ids].sort((a, b) => a - b);
  if (into === undefined || rest.length === 0) return;
  try {
    const r = await api.call<{ merged: number; count: number }>("POST", "/v1/admin/items/merge", { into, ids: rest });
    notify({ text: `Merged ${r.merged} into #${into} (seen ${r.count}×)` });
    after();
  } catch (e) {
    notify({ text: errorText(e), tone: "error" });
  }
}

/** One bulk call (status, label, restore, delete-forever); tells the owner the count or the error. */
export async function bulk(api: Api, body: Record<string, unknown>, notify: Notify, after: () => void): Promise<void> {
  try {
    const { affected } = await api.call<{ affected: number }>("POST", "/v1/admin/items/bulk", body);
    notify({ text: `Updated ${affected} item${affected === 1 ? "" : "s"}` });
    after();
  } catch (e) {
    notify({ text: errorText(e), tone: "error" });
  }
}
