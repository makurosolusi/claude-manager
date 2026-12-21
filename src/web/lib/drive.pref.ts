// "Manager can drive this dashboard" (T-838): kept in this browser, ON unless the stored value is exactly "off"
// (the drive toast's Stop writes "off" directly; the tab executor reads the key on every op).

/** localStorage key of the drive preference. */
export const MANAGER_DRIVE_KEY = "cm-manager-drive";
/** Window event fired after this module changes the preference; `detail` is the new on/off. */
export const MANAGER_DRIVE_EVENT = "cm:manager-drive";

/** Whether managers may drive this dashboard; blocked storage counts as on (the default). */
export function readManagerDrive(store?: Pick<Storage, "getItem">): boolean {
  try { return (store ?? localStorage).getItem(MANAGER_DRIVE_KEY) !== "off"; } catch { return true; }
}

/** Saves the preference and tells listeners in this page; blocked storage only loses the memory. */
export function writeManagerDrive(on: boolean, store?: Pick<Storage, "setItem">, target: Pick<EventTarget, "dispatchEvent"> | undefined = globalThis.window): void {
  try { (store ?? localStorage).setItem(MANAGER_DRIVE_KEY, on ? "on" : "off"); } catch { /* storage blocked: the choice holds for this page view only */ }
  target?.dispatchEvent(new CustomEvent(MANAGER_DRIVE_EVENT, { detail: on }));
}
