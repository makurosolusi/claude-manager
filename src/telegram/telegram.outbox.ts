import type { OutboxDeps, TelegramOutbox } from "./telegram.contracts.ts";

// STUB(telegram step 0): Group A replaces this body in phase 1; it must not reach main as a stub.

/** The persistent outbox that sends queued items to the paired owner. */
export function createOutbox(deps: OutboxDeps): TelegramOutbox {
  void [deps];
  throw new Error("telegram outbox: not implemented yet (Group A, phase 1)");
}
