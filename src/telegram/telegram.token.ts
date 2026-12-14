import type { TelegramToken, TokenDeps } from "./telegram.contracts.ts";

// STUB(telegram step 0): Group B replaces this body in phase 1; it must not reach main as a stub.

/** The bot token service; the value never leaves the host process. */
export function createTokenService(deps: TokenDeps): TelegramToken {
  void [deps];
  throw new Error("telegram token: not implemented yet (Group B, phase 1)");
}
