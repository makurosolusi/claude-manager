import { useState, useSyncExternalStore } from "react";
import { History, KeyRound } from "lucide-react";
import type { SyncMeta } from "../../server/dashboard.types.ts";
import { words } from "../../lang/lang.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { isMac } from "@/components/command.palette.tsx";
import { DRAWER_WIDE } from "@/components/shell.drawer.tsx";
import { SystemCard } from "@/components/shell.system.tsx";
import { SkeletonBar } from "@/components/ui/skeleton.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { UpdateChip } from "@/components/update.card.tsx";
import { WhatsnewEntry } from "@/components/whatsnew.entry.tsx";
import { authStatus } from "@/components/workspace.rail.auth.tsx";
import { getSession } from "@/lib/api.write.ts";
import { useAuth } from "@/lib/claude.auth.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { Z } from "@/lib/layers.ts";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { DOCK_VAR } from "@/lib/notes.float.use.ts";
import { settingsHref } from "@/lib/settings.routes.ts";
import { CHATS_PANEL_ID, useChatsPanel } from "@/lib/workspace.chats.panel.ts";

const SignInSheet = lazyPage("SignInSheet", () => import("@/components/workspace.signin.tsx").then((m) => m.SignInSheet), { quiet: true });

const SAY = words(
  { bar: "Status bar", history: "Chat history" },
  { bar: "Bilah status", history: "Riwayat chat" },
);

const wideQuery = () => globalThis.matchMedia?.(DRAWER_WIDE);
const subscribeWide = (changed: () => void) => {
  const mq = wideQuery();
  mq?.addEventListener?.("change", changed);
  return () => mq?.removeEventListener?.("change", changed);
};
/** True from the width where the sidebar and the status bar show. */
export const useWide = (): boolean => useSyncExternalStore(subscribeWide, () => wideQuery()?.matches ?? false, () => false);

/** The Claude connection: a click opens the sign-in sheet when it helps, else Settings › Claude Code. */
function Connection() {
  const auth = useAuth();
  const [sheet, setSheet] = useState<"unused" | "open" | "closed">("unused");
  const s = authStatus(auth);
  const icon = s.act ? <ActMark act={s.act} /> : <KeyRound aria-hidden className={cn("size-3.5 flex-none", TONE_CLASSES[s.tone].text)} />;
  const body = <>{icon}<span className="truncate">{s.text}</span></>;
  return (
    <>
      {s.checking ? (
        <div className="flex h-full min-w-0 items-center gap-1.5 px-2">{icon}<SkeletonBar className="h-3 w-28" /><span role="status" className="sr-only">{s.text}</span></div>
      ) : (
        <Tooltip side="top" className="h-full min-w-0" content={s.tip ?? s.text}>
          {s.sheet && getSession()?.token !== null
            ? <button type="button" onClick={() => setSheet("open")} className="status-item">{body}</button>
            : <a href={settingsHref("claude-code")} aria-label={s.tip ? `${s.text}. ${s.tip}` : undefined} className="status-item">{body}</a>}
        </Tooltip>
      )}
      {sheet !== "unused" && <SignInSheet open={sheet === "open"} auth={auth} onClose={() => setSheet("closed")} onDone={() => {}} />}
    </>
  );
}

/** Folds the Workspace's chats panel open or shut; ⌥H and the list's own button share its state. */
function ChatHistory() {
  const panel = useChatsPanel();
  const label = SAY().history;
  return (
    <Tooltip side="top" className="h-full min-w-0" content={`${label} (${isMac() ? "⌥H" : "Alt+H"})`}>
      <button type="button" aria-expanded={panel.open} aria-controls={CHATS_PANEL_ID} data-chats-toggle="" onClick={panel.toggle} className="status-item aria-expanded:text-foreground">
        <History aria-hidden className="size-3.5 flex-none" />
        <span className="truncate">{label}</span>
      </button>
    </Tooltip>
  );
}

/** The thin bar along the bottom of a wide window, under the icon sidebar and the page (docs/plans/status-bar.md). */
export function StatusBar({ path, meta }: { path: string; meta: SyncMeta | undefined }) {
  return (
    <section aria-label={SAY().bar} data-status-bar="" style={{ paddingRight: `var(${DOCK_VAR}, 0px)` }}
      className={`fixed inset-x-0 bottom-0 ${Z.nav} flex h-(--status-bar) items-stretch justify-between gap-4 whitespace-nowrap border-t bg-background`}>
      <div className="flex min-w-0 items-stretch">
        <Connection />
        {path === "/workspace" && <ChatHistory />}
      </div>
      <div className="flex min-w-0 items-stretch justify-end">
        <UpdateChip />
        <WhatsnewEntry bar />
        <SystemCard meta={meta} bar />
      </div>
    </section>
  );
}
