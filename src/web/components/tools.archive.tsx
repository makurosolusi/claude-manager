import { useState } from "react";
import { HostDownNotice } from "@/components/host.down.notice.tsx";
import { Block } from "@/components/tools.detail.tsx";
import { TOOLS_API } from "@/components/tools.tab.note.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { ToolboxAct, ToolboxAction, ToolboxActReply, ToolboxFacts } from "../../tools/tools.types.ts";
import { useWriteMode } from "@/lib/agent.write.ts";
import { ApiWriteError, sendJson } from "@/lib/api.write.ts";
import { BOX_SAY, withReason } from "@/lib/tools.toolbox.words.ts";

const ACT_API = `${TOOLS_API}/toolbox/act`;
/** The route's answer while the app's background service is stopped. */
const HOST_DOWN = 503;

type Failure = { action: ToolboxAction; hostDown?: true; text?: string };

/** Archive, Undo and Restore of one tool: one click each, as each can be taken back. `onActed` reads the tool again. */
export function ToolboxArchive({ id, facts, onActed }: { id: string; facts: ToolboxFacts; onActed: () => void }) {
  const say = BOX_SAY();
  const writable = useWriteMode() !== false;
  const [busy, setBusy] = useState<ToolboxAction>();
  const [failure, setFailure] = useState<Failure>();
  // What he did counts until the tool is read again: then `facts` is another object.
  const [did, setDid] = useState<{ action: ToolboxAction; on: ToolboxFacts }>();
  const archived = did?.on === facts ? did.action === "archive" : facts.state === "archived";
  const next: ToolboxAction = archived ? "restore" : "archive";

  const act = async (action: ToolboxAction) => {
    if (busy) return;
    setBusy(action);
    setFailure(undefined);
    try {
      const reply = await sendJson<ToolboxActReply>("POST", ACT_API, { action, id } satisfies ToolboxAct, "");
      if ("refused" in reply) setFailure({ action, text: withReason(say.notDone[action], reply.refused) });
      else setDid({ action, on: facts });
    } catch (err) {
      console.warn(`toolbox ${action} ${id}: ${(err as Error).message}`);
      setFailure(err instanceof ApiWriteError && err.status === HOST_DOWN ? { action, hostDown: true } : { action, text: say.noAnswer[action] });
    } finally {
      setBusy(undefined);
      onActed(); // also after a failure: it may have been done all the same
    }
  };

  const status = busy ? say.actBusy[busy] : archived ? say.archived : did?.action === "restore" ? say.restored : say.archiveNote;
  return (
    <Block title={say.keep}>
      <p role="status" className="text-sm break-words text-muted-foreground">{status}</p>
      {failure?.hostDown && <>
        <p className="text-sm font-medium break-words">{say.notDone[failure.action]}.</p>
        <HostDownNotice onStarted={() => void act(failure.action)} />
      </>}
      {failure?.text && <p role="alert" className="text-sm font-medium break-words">{failure.text}</p>}
      {/* One button that changes its name, so the focus stays on it; not `disabled` while busy, which would drop the focus. */}
      {writable && <Button type="button" variant="outline" size="sm" className="self-start" aria-disabled={!!busy}
        // The second click of a double click must not take back what the first one did.
        onClick={(e) => { if (!(e.detail > 1)) void act(next); }}>
        {!archived ? say.act.archive : did?.action === "archive" ? say.act.undo : say.act.restore}
      </Button>}
    </Block>
  );
}
