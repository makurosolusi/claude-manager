import type { ManagerRow } from "../../server/managers.types.ts";

/** The Work board's summary line of one live chat, for its sidebar glyph's hover; undefined when the host sent none (an older host, or a chat with no board). */
export function boardLineOf(managers: readonly ManagerRow[], chatId: string): string | undefined {
  const line = managers.find((m) => m.id === chatId)?.board?.line;
  return line ? line : undefined;
}
