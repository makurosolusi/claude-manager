import { useState } from "react";
import { History, KeyRound } from "lucide-react";
import type { SyncMeta } from "../../server/dashboard.types.ts";
import { words } from "../../lang/lang.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { SystemCard } from "@/components/shell.system.tsx";
import { SpeechLine } from "@/components/speech.controls.tsx";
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
import { CHATS_PANEL_ID, pressHistory, useHistoryOnScreen } from "@/lib/workspace.chats.panel.ts";
import { useKeyLabel } from "@/lib/shortcuts.keys.ts";

const SignInSheet = lazyPage("SignInSheet", () => import("@/components/workspace.signin.tsx").then((m) => m.SignInSheet), { quiet: true });

const SAY = words(
  { bar: "Status bar", history: "Chat history" },
  { bar: "Bilah status", history: "Riwayat chat" },
);

/** The Claude connection: a click opens the sign-in sheet when it helps, else Settings › Claude Code. */
export function Connection({ auth }: { auth: ReturnType<typeof useAuth> }) {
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

/** Opens or closes the Workspace's chat history, unfolding a folded list first; ⌥H does the same. */
export function ChatHistory() {
  const open = useHistoryOnScreen();
  const label = SAY().history;
  const key = useKeyLabel("chats");
  return (
    <Tooltip side="top" className="h-full min-w-0" content={key ? `${label} (${key})` : label}>
      <button type="button" aria-expanded={open} aria-controls={CHATS_PANEL_ID} data-chats-toggle="" onClick={pressHistory} className="status-item aria-expanded:text-foreground">
        <History aria-hidden className="size-3.5 flex-none" />
        <span className="truncate">{label}</span>
      </button>
    </Tooltip>
  );
}

/** The thin bar along the bottom of a wide window, under the icon sidebar and the page (docs/plans/status-bar.md). */
export function StatusBar({ path, meta }: { path: string; meta: SyncMeta | undefined }) {
  const auth = useAuth();
  return (
    <section aria-label={SAY().bar} data-status-bar="" style={{ paddingRight: `var(${DOCK_VAR}, 0px)` }}
      className={`fixed inset-x-0 bottom-0 ${Z.nav} flex h-(--status-bar) items-stretch justify-between gap-4 border-t bg-background`}>
      <div className="flex min-w-0 items-stretch">
        <SpeechLine />
        <Connection auth={auth} />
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
