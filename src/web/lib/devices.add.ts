import type { DeviceAddress } from "../../server/gate.contracts.ts";
import type { DeviceView } from "../../server/devices.store.ts";
import { settingsHref } from "./settings.routes.ts";

// "Add a device" for Settings › System › Other devices, also asked for from next to the dashboard address.

/** Answer of POST /api/devices/pair-code. No `addresses` = the dashboard answers on this computer only. */
export interface PairCode { code: string; expiresAt: string; addresses: DeviceAddress[] }

/** Settings › System, scrolled to Other devices. */
export const DEVICES_HREF = settingsHref("system", { focus: "devices" });

const ADD_EVENT = "devices:add";
let wanted = false;

/** Opens Other devices and presses Add a device there. Never by a link: an address alone must not make a code. */
export function requestAddDevice(): void {
  wanted = true;
  location.hash = DEVICES_HREF;
  window.dispatchEvent(new Event(ADD_EVENT));
}

/** Runs `add` for a request made before the panel was on screen, and for later ones. Returns the clean-up. */
export function onAddDevice(add: () => void): () => void {
  const run = () => { if (wanted) { wanted = false; add(); } };
  run();
  window.addEventListener(ADD_EVENT, run);
  return () => window.removeEventListener(ADD_EVENT, run);
}

/** The link a device opens: the code sits in the fragment, which browsers never send to a server. */
export const pairLink = (address: DeviceAddress, code: string): string => `${address.url}/pair#c=${code}`;

/** The first device paired since `known` was taken; undefined while none has. */
export const newDevice = (known: readonly string[], devices: readonly DeviceView[]): DeviceView | undefined => devices.find((d) => !known.includes(d.id));
