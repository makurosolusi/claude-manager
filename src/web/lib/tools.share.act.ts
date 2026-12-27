import type { ShareAct, ToolboxActReply } from "../../tools/tools.types.ts";
import { TOOLS_API } from "@/components/tools.tab.note.tsx";
import { ApiWriteError, sendJson } from "@/lib/api.write.ts";
import { SHARE_SAY } from "@/lib/tools.share.words.ts";

export const ACT_API = `${TOOLS_API}/toolbox/act`;
/** The route's answer while the app's background service is stopped. */
export const HOST_DOWN = 503;

/** Why it was not done, in a sentence for him. */
export interface ShareFailure { act: ShareAct; text: string; hostDown?: true }

const running = new Map<string, Promise<ShareFailure | null>>();

async function send(act: ShareAct): Promise<ShareFailure | null> {
  const say = SHARE_SAY();
  try {
    const reply = await sendJson<ToolboxActReply>("POST", ACT_API, act, "");
    if (!("refused" in reply)) return null;
    // Loaded on a refusal only: the reasons' words are the Tools page's, and "Needs you" is on the opening page.
    const { withReason } = await import("@/lib/tools.toolbox.words.ts");
    return { act, text: withReason(say.notDone[act.action], reply.refused) };
  } catch (err) {
    console.warn(`toolbox ${act.action} ${act.id}: ${(err as Error).message}`);
    return err instanceof ApiWriteError && err.status === HOST_DOWN ? { act, hostDown: true, text: say.hostDown[act.action] } : { act, text: say.noAnswer[act.action] };
  }
}

/** The owner's answer about sharing, for the card and the page alike; null when done. The same answer given again while it runs is one request. */
export function shareTool(act: ShareAct): Promise<ShareFailure | null> {
  const key = JSON.stringify(act);
  let going = running.get(key);
  if (!going) running.set(key, (going = send(act).finally(() => running.delete(key))));
  return going;
}
