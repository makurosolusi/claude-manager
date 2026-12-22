// What the access gate and the page both need to know. No imports, so the browser bundle can use it too.

/** The page and the POST a device without pairing may reach. */
export const PAIR_PAGE = "/pair";
export const PAIR_API = "/api/devices/pair";
/** Set on `/pair` when the visitor was paired before: the page then says the device was removed. */
export const REMOVED_PARAM = "removed";
/** Names why the gate itself refused an /api request, so the page can tell that from an endpoint's own 401 or 403. */
export const GATE_HEADER = "x-cm-gate";
/** `pair` = this device is not paired (any more); `host` = the dashboard does not know the address it was opened by. */
export type GateReason = "pair" | "host";
/** Machine codes of a refused pairing (POST /api/devices/pair). */
export type PairRefusal = "bad-code" | "too-many";
/** An address another device can open; `ready` false = this computer got it after the dashboard started, so it needs a restart. */
export interface DeviceAddress { label: string; url: string; ready: boolean }
