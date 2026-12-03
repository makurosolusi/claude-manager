import { useState } from "react";
import { AgentChip, ModeChip, ModelChip } from "@/components/workspace.chips.tsx";
import { WorkspaceComposer } from "@/components/workspace.composer.tsx";
import { Greeting, Starters } from "@/components/workspace.empty.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { ProblemCard } from "@/components/workspace.states.tsx";
import { ManagersApiError, whyOf } from "@/lib/managers.client.ts";
import { setManagerModel } from "@/lib/smart.client.ts";
import { useAttachments } from "@/lib/workspace.attach.ts";
import { sendWorkspaceMessage, setPermissionMode, startChat, type PermissionMode, type WorkspaceRoot } from "@/lib/workspace.client.ts";
import { classifyProblem, type AgentKey } from "@/lib/workspace.model.ts";
import { EMPTY_META } from "@/lib/workspace.meta.ts";

interface Props { root: WorkspaceRoot; agent: AgentKey; readOnly: boolean; onAgent: (key: AgentKey) => void; onChat: () => void }

/** The empty Workspace: greeting, centred composer and starters. The chat is only started by the first message. */
export function NewChat({ root, agent, readOnly, onAgent, onChat }: Props) {
  const attach = useAttachments(root.id);
  const [fill, setFill] = useState<{ text: string; n: number }>();
  const [model, setModel] = useState<string | undefined>();
  const [mode, setMode] = useState<PermissionMode>("default");
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState<{ detail: string; code?: string; retry: () => void } | null>(null);

  const start = async (text: string, images: { id: string }[]) => {
    setStarting(true);
    setFailed(null);
    try {
      const m = await startChat(root.id, agent);
      if (model) await setManagerModel(m.id, model);
      if (mode !== "default") await setPermissionMode(m.id, mode);
      await sendWorkspaceMessage(m.id, text, images);
      onChat();
      location.hash = workspaceHref(root.id, m.id);
    } catch (e) {
      setFailed({ detail: whyOf(e), code: e instanceof ManagersApiError ? e.code : undefined, retry: () => void start(text, images) });
    } finally {
      setStarting(false);
    }
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-6 overflow-y-auto px-4 py-8">
      <div className="flex w-full max-w-[760px] flex-col gap-6">
        <Greeting />
        {failed && <ProblemCard problem={classifyProblem(failed.code)} detail={failed.detail} onRetry={failed.retry} />}
        <WorkspaceComposer
          onSend={(t, i) => void start(t, i)}
          working={false}
          starting={starting}
          onStop={() => {}}
          onNewChat={() => setFill((f) => ({ text: "", n: (f?.n ?? 0) + 1 }))}
          meta={EMPTY_META}
          attach={attach}
          fill={fill}
          placeholder={`Ask Claude about ${root.name}`}
          blockedReason={readOnly ? "This dashboard is read-only, so chats cannot be started here." : undefined}
          chips={<><AgentChip value={agent} cwd={root.id} confirm={false} onPick={onAgent} /><ModelChip model={model} busy={false} onPick={(m) => setModel(m ?? undefined)} /><ModeChip mode={mode} onPick={setMode} /></>}
        />
        <Starters onPick={(text) => setFill((f) => ({ text, n: (f?.n ?? 0) + 1 }))} />
      </div>
    </div>
  );
}
