import { TELEGRAM_API_BASE, type TgApi } from "./telegram.types.ts";

// STUB(telegram step 0): Group A replaces this body in phase 1; it must not reach main as a stub.

/** A Bot API client for `token`; `baseUrl` is the test seam (H1), never read from config or env. */
export function createTgApi(token: string, baseUrl: string = TELEGRAM_API_BASE): TgApi {
  void [token, baseUrl];
  throw new Error("telegram api: not implemented yet (Group A, phase 1)");
}
