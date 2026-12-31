import { gatedFetch } from "./device.gate.ts";
import { holdingFetch, line } from "./line.ts";
import { createQueue, MAX_LOW_READS, MAX_READS } from "./net.queue.ts";

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/** Every API call goes through window.fetch, so one wrapper sees the moment this device is removed. `around` is one more, outside the others. */
export function startFetch(around: (inner: Fetch) => Fetch = (inner) => inner): void {
  const queued = createQueue(window.fetch.bind(window), { max: MAX_READS, maxLow: MAX_LOW_READS });
  // Outside the queue, so a read that waits for a lost line takes no turn.
  const held = holdingFetch(queued, line);
  // "/" with only a new hash would not reload, hence reload().
  const gated = gatedFetch(held, () => location.hash, (url) => (url === "/" ? location.reload() : location.replace(url)));
  window.fetch = Object.assign(around(gated), { preconnect: () => undefined });
}
