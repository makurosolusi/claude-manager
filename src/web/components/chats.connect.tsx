// Connecting his own Telegram account to the Messages card (docs/plans/messages-card-t2609.md, step 3).
import type { ChatsState, LinkBody } from "../../chats/chats.types.ts";

export interface ChatsConnectProps {
  /** Every state but "connecting" and "ready"; a trouble only when nothing is linked. */
  state: Exclude<ChatsState, { step: "connecting" | "ready" }>;
  /** Asks for the QR code; with `id` and `hash` the registration is stored first. Rejects with a FilesError. */
  onLink: (body: LinkBody) => Promise<void>;
  onPassword: (password: string) => Promise<void>;
  /** Ends a sign-in that has begun. */
  onCancel: () => Promise<void>;
}

export function ChatsConnect(_props: ChatsConnectProps) {
  return null;
}
