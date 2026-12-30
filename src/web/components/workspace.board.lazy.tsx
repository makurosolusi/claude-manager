import { lazyPage } from "@/lib/lazy.page.tsx";

/** The board shows on a click or a drag: its code is downloaded right after first paint (lazy.page.tsx). */
export const WorkspaceBoard = lazyPage("WorkspaceBoard", () => import("@/components/workspace.board.tsx").then((m) => m.WorkspaceBoard), { quiet: true });
