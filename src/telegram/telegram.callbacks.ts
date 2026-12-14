import type { TelegramCallbacks, TelegramDbDeps } from "./telegram.contracts.ts";

// STUB(telegram step 0): Group B replaces this body in phase 1; it must not reach main as a stub.

/** Inline-button nonces, stored in telegram.db. */
export function createCallbacks(deps: TelegramDbDeps): TelegramCallbacks {
  void [deps];
  throw new Error("telegram callbacks: not implemented yet (Group B, phase 1)");
}
