import { useEffect, useState } from "react";
import { ConnectingSkeleton } from "@/components/workspace.states.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { reopenChat, type ReopenResult } from "@/lib/chat.reopen.ts";

const LINK = "inline-flex h-9 items-center rounded-md border px-4 text-sm font-medium hover:bg-accent max-sm:min-h-11";

/** Why a link could not open its chat, and what still exists: the project's chats and the stored images on the Machine page. */
export function ReopenProblem({ why, root }: { why: string; root: string | undefined }) {
  return (
    <div className="mx-auto flex max-w-[560px] flex-col items-center gap-3 px-4 py-16 text-center">
      <h2 className="text-lg font-medium">{why}</h2>
      <p className="text-sm text-muted-foreground">The project's other chats are still in the sidebar, and every stored image is listed on the Machine page.</p>
      <div className="flex flex-wrap justify-center gap-2">
        <a href={workspaceHref(root)} className={LINK}>Open the project's chats</a>
        <a href="#/machine" className={LINK}>Open the Machine page</a>
      </div>
    </div>
  );
}

/**
 * A link to a chat that is not open (Locate on the Machine page, Locate its chat after a Restore): reopens it as the sidebar
 * reopens a past chat, then opens it with the link's `locate` kept; a chat with no record left says so.
 */
export function ReopenChat({ chat, root, locate }: { chat: string; root: string | undefined; locate: string | null }) {
  const [result, setResult] = useState<ReopenResult | null>(null);
  useEffect(() => {
    let live = true;
    void reopenChat(chat).then((r) => {
      if (!live) return;
      if (r.ok) location.hash = workspaceHref(r.root ?? root, r.id, locate ? { locate } : {});
      else setResult(r);
    }, (e: unknown) => { if (live) setResult({ ok: false, gone: false, why: `Could not reopen that chat: ${(e as Error).message}` }); });
    return () => { live = false; };
  }, [chat]);
  if (!result || result.ok) return <ConnectingSkeleton />;
  return <ReopenProblem why={result.why} root={root} />;
}
