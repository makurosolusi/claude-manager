import type { AgentDetail } from "../../server/agents.types.ts";
import { CopyButton } from "@/components/agent.copy.tsx";
import { missing } from "@/components/agent.panels.tsx";
import { Panel } from "@/components/panel.tsx";
import { outlineOf, PROMPT_WORDS_HINT, splitShared, tokenEstimate, wordCount } from "@/lib/agent.prompt.ts";
import { fmtInt } from "@/lib/format.ts";

/** Where the system prompt came from, in words. */
const PROMPT_SOURCE = { default: "Default", config: "Edited by you", file: "From file" } as const;
const PRE = "max-h-[70vh] overflow-auto font-mono text-[12.5px] whitespace-pre-wrap break-words";

/** Prompt text with `##` headings turned into anchor targets (one `<pre>` per section keeps the jump links working). */
function Sections({ text, prefix }: { text: string; prefix: string }) {
  const ids = new Map(outlineOf(text, prefix).map((o, i) => [i, o.id]));
  const parts = text.split(/\n(?=## +\S)/);
  let n = -1;
  return <>{parts.map((p, i) => <pre key={i} id={/^## +\S/.test(p) ? ids.get(++n) : undefined} className="scroll-mt-20 whitespace-pre-wrap break-words font-mono text-[12.5px]">{p}</pre>)}</>;
}

/** Source badge text; "Edited by you" only for a preset whose prompt differs from its default (a custom agent has nothing to compare). */
export const promptSourceLabel = (a: AgentDetail): string | null =>
  !a.prompt_source ? null : a.prompt_source === "config" && !(a.kind === "preset" && a.customized.includes("prompt")) ? null : PROMPT_SOURCE[a.prompt_source];

/** System prompt: source badge, word and token counts, a jump outline, the shared worker rules collapsed, and Copy. */
export function PromptPanel({ agent }: { agent: AgentDetail }) {
  const prompt = agent.prompt;
  const { own, shared } = splitShared(prompt ?? "");
  const outline = outlineOf(own);
  return (
    <Panel
      title="System prompt"
      action={<span className="flex items-center gap-2 text-xs text-fg-subtle">{promptSourceLabel(agent) && <span className="rounded-sm border px-1.5 py-0.5">{promptSourceLabel(agent)}</span>}{prompt && <CopyButton text={prompt} label="Copy system prompt" withLabel />}</span>}
    >
      {!prompt ? <p className="text-sm text-muted-foreground">{missing(agent, "No prompt available.")}</p> : (
        <>
          <p className="text-xs text-muted-foreground">{fmtInt(wordCount(prompt))} words · about {fmtInt(tokenEstimate(prompt))} tokens{agent.kind === "preset" ? ` · ${PROMPT_WORDS_HINT}` : ""}</p>
          {outline.length > 1 && (
            <nav aria-label="Prompt sections"><ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
              {outline.map((o) => <li key={o.id}><a href={`#${o.id}`} onClick={(e) => { e.preventDefault(); document.getElementById(o.id)?.scrollIntoView({ block: "start" }); }} className="inline-flex underline-offset-2 hover:underline max-sm:min-h-11 max-sm:items-center">{o.title}</a></li>)}
            </ul></nav>
          )}
          <div className="flex max-h-[70vh] flex-col gap-3 overflow-auto"><Sections text={own} prefix="prompt" /></div>
          {shared && (
            <details className="rounded-md border px-3 py-2">
              <summary className="cursor-pointer text-sm font-medium max-sm:min-h-11 max-sm:leading-[2.75rem]">Shared by all workers <span className="font-normal text-muted-foreground">· working rules and report format</span></summary>
              <pre className={PRE}>{shared}</pre>
            </details>
          )}
        </>
      )}
    </Panel>
  );
}
