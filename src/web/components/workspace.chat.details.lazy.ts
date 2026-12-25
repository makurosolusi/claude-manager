import { lazyPage } from "@/lib/lazy.page.tsx";

/** The Chat details dialog, downloaded on first use: its panels are not needed to paint a chat. */
export const LazyChatDetails = lazyPage("ChatDetails", () => import("@/components/workspace.chat.details.tsx").then((m) => m.ChatDetails), { quiet: true });
