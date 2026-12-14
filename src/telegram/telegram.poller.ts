import type { PollerDeps, TelegramPoller } from "./telegram.contracts.ts";

// STUB(telegram step 0): Group A replaces this body in phase 1; it must not reach main as a stub.

/** The getUpdates long-polling loop. */
export function createPoller(deps: PollerDeps): TelegramPoller {
  void [deps];
  throw new Error("telegram poller: not implemented yet (Group A, phase 1)");
}
