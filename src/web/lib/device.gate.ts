import { GATE_HEADER, PAIR_PAGE, REMOVED_PARAM } from "../../server/gate.contracts.ts";
import { clearView } from "./view.store.ts";

// The server never hands the app to a device that is not paired (src/server/app.shell.ts). This covers the page that was
// already open when the device was removed: the first refused call swaps the whole page, instead of an error in every component.

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/** Where a refusal of the access gate leads: the "removed" page, keeping the open page as the way back; "/" (which explains the address) for a host. */
export const gateTarget = (gate: string | null, hash: string): string | null =>
  gate === "pair" ? `${PAIR_PAGE}?${REMOVED_PARAM}=1${hash.startsWith("#/") ? hash : ""}` : gate === "host" ? "/" : null;

/** `inner`, watching for the gate's own refusals. The refused call never settles: the page is leaving, and nothing should draw an error meanwhile. */
export function gatedFetch(inner: Fetch, hash: () => string, leave: (url: string) => void): Fetch {
  let leaving = false;
  return async (input, init) => {
    const res = await inner(input, init);
    const target = gateTarget(res.headers.get(GATE_HEADER), hash());
    if (!target) return res;
    // A removed device keeps nothing; the "removed" page deletes the database too, should this not finish.
    if (!leaving && res.headers.get(GATE_HEADER) === "pair") void clearView();
    if (!leaving) leave(target);
    leaving = true;
    return new Promise<Response>(() => undefined);
  };
}
