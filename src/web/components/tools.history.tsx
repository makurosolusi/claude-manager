import type { ToolboxDetail } from "../../tools/tools.types.ts";
import { botName } from "@/lib/bot.persona.ts";
import { fmtTime } from "@/lib/format.ts";
import { whoName } from "@/lib/tools.view.ts";
import { BOX_SAY } from "@/lib/tools.toolbox.words.ts";

export const Muted = ({ children }: { children: string }) => <p className="text-sm text-muted-foreground">{children}</p>;

/** The history records the owner as "owner" and the app itself as "host"; anyone else is an agent. */
function doer(who: string): string {
  if (who === "owner") return BOX_SAY().you;
  return who === "host" ? BOX_SAY().theApp : botName(whoName(who));
}

/** An agent's reason stays as written, but for the one the app writes for it. The owner's and the app's own acts say it in their title. */
function reason({ event, who, why }: ToolboxDetail["history"][number]): string {
  if (who === "owner" || who === "host") return "";
  return event === "tested" && why === "ran its test cases" ? BOX_SAY().ranTests : why;
}

export function History({ detail, hideProjects, now }: { detail: ToolboxDetail; hideProjects: boolean; now: number }) {
  const say = BOX_SAY();
  if (!detail.history.length) return <Muted>{say.noHistory}</Muted>;
  return (
    <ol className="flex flex-col gap-1 rounded-lg bg-foreground/[0.04]">
      {detail.history.map((e, n) => {
        const why = reason(e);
        return (
          <li key={n} className="flex flex-col gap-0.5 px-3 py-2 text-sm break-words">
            <span className="font-medium">{(e.ok === false && say.notPassed[e.event]) || say.events[e.event]} · {say.version(e.version)}</span>
            <span className="text-xs text-muted-foreground">
              {[fmtTime(e.at, now), doer(e.who), hideProjects ? "" : e.project].filter(Boolean).join(" · ")}
            </span>
            {why && <span>{why}</span>}
          </li>
        );
      })}
    </ol>
  );
}
