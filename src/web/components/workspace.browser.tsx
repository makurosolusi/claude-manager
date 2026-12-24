import type { ComponentProps } from "react";
import { PreviewTab } from "@/components/workspace.preview.tsx";
import { WorkspaceBrowserAgent } from "@/components/workspace.browser.agent.tsx";
import { cn } from "@/lib/cn.ts";
import type { BrowserSource } from "@/lib/workspace.browser.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ source: "Browser source", app: "My app", agent: "Agent session" }, { source: "Sumber browser", app: "Aplikasi saya", agent: "Sesi agent" });
const SOURCES: readonly BrowserSource[] = ["app", "agent"];
const PANE = "flex min-h-0 flex-1 flex-col [&[hidden]]:hidden";

type AgentProps = ComponentProps<typeof WorkspaceBrowserAgent>;
interface Props extends Omit<AgentProps, "visible"> {
  source: BrowserSource;
  onSource: (s: BrowserSource) => void;
  /** The tab is on screen with the panel open: the live view only streams then. */
  visible: boolean;
  preview: ComponentProps<typeof PreviewTab>;
}

/** The Browser tab: "My app" is the Preview as it was, "Agent session" the agent's live browser. The Preview stays mounted (its console and width) while the other source shows. */
export function WorkspaceBrowser({ source, onSource, visible, preview, ...agent }: Props) {
  const t = SAY();
  return (
    <>
      <div role="group" aria-label={t.source} className="flex flex-none gap-0.5 border-b p-1">
        {SOURCES.map((id) => (
          <button key={id} type="button" aria-pressed={source === id} onClick={() => onSource(id)}
            className={cn("focus-ring h-7 rounded-md px-3 text-sm max-sm:min-h-11", source === id ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground")}>{t[id]}</button>
        ))}
      </div>
      <div hidden={source !== "app"} className={PANE}><PreviewTab {...preview} /></div>
      <div hidden={source !== "agent"} className={PANE}>{source === "agent" && <WorkspaceBrowserAgent {...agent} visible={visible} />}</div>
    </>
  );
}
