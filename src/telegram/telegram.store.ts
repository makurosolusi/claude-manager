import type { TelegramDbDeps, TelegramStore } from "./telegram.contracts.ts";

// STUB(telegram step 0): Group B replaces this body in phase 1; it must not reach main as a stub.

/** telegram.db access over an open database (`openTelegramDb`). */
export function createStore(deps: TelegramDbDeps): TelegramStore {
  void [deps];
  throw new Error("telegram store: not implemented yet (Group B, phase 1)");
}
