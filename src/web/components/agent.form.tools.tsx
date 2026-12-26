import { useId, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { Input } from "@/components/ui/input.tsx";
import { FOCUS, Group, ErrorText, Hint, describe } from "@/components/agent.form.fields.tsx";
import { MCP_RE, parseMcpList, type FormState, type ToolsMode } from "@/lib/agent.form.ts";
import { cn } from "@/lib/cn.ts";
import { toolIcon } from "@/lib/icon.map.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    legend: "Tools", mode: "Tools mode", allBlocked: "All tools except the blocked ones", allButAgent: "All tools except Agent", only: "Only these",
    blocked: "Blocked tools", mcp: "MCP tools", mcpHint: "Comma or newline separated: mcp__server or mcp__server__tool. Press Enter to add.",
    remove: (name: string) => `Remove ${name}`,
  },
  {
    legend: "Tools", mode: "Mode tool", allBlocked: "Semua tool kecuali yang diblokir", allButAgent: "Semua tool kecuali Agent", only: "Hanya yang ini",
    blocked: "Tool yang diblokir", mcp: "Tool MCP", mcpHint: "Pisahkan dengan koma atau baris baru: mcp__server atau mcp__server__tool. Tekan Enter untuk menambahkan.",
    remove: (name) => `Hapus ${name}`,
  },
);

interface Props {
  state: FormState;
  set: (patch: Partial<FormState>) => void;
  knownTools: string[];
  error?: string;
  mcpError?: string;
  onTouch: () => void;
  /** Edit only: show the blocked-tools picker in "all" mode (create always blocks Agent). */
  showBlocked?: boolean;
  toolsMark?: ReactNode;
  blockedMark?: ReactNode;
}

/** Checkbox grid of tool names; checked names outside `known` (e.g. mcp__cm) are listed after them. */
function ToolGrid({ known, checked, onToggle }: { known: string[]; checked: string[]; onToggle: (t: string) => void }) {
  const all = [...known, ...checked.filter((t) => !known.includes(t))];
  return (
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-3">
      {all.map((t) => { const Icon = toolIcon(t); return (
        <label key={t} className="flex min-h-9 max-sm:min-h-11 cursor-pointer items-center gap-2 rounded-md border px-2 py-1 text-sm has-checked:border-ring has-checked:bg-accent has-focus-visible:outline-2 has-focus-visible:outline-solid has-focus-visible:outline-ring">
          <input type="checkbox" checked={checked.includes(t)} onChange={() => onToggle(t)} className="sr-only" />
          <Icon aria-hidden className="size-3.5 shrink-0" /><span className="truncate font-mono text-xs">{t}</span>
        </label>
      ); })}
    </div>
  );
}

const flip = (list: string[], t: string) => (list.includes(t) ? list.filter((x) => x !== t) : [...list, t]);

/** Tools fieldset: all tools (minus the blocked ones) or an explicit checkbox grid plus MCP chips. */
export function ToolFields({ state, set, knownTools, error, mcpError, onTouch, showBlocked, toolsMark, blockedMark }: Props) {
  const id = useId();
  const [draft, setDraft] = useState("");
  const say = SAY();
  const modes: [ToolsMode, string][] = [["all", showBlocked ? say.allBlocked : say.allButAgent], ["only", say.only]];
  const commit = () => {
    const add = parseMcpList(draft);
    if (add.length) set({ mcp: [...new Set([...state.mcp, ...add])] });
    setDraft("");
    onTouch();
  };
  return (
    <Group id={id} legend={say.legend} error={error} action={toolsMark}>
      <div role="radiogroup" aria-label={say.mode} className="flex flex-wrap gap-x-4 gap-y-2">
        {modes.map(([m, label]) => (
          <label key={m} className="inline-flex min-h-6 max-sm:min-h-11 cursor-pointer items-center gap-1.5 text-sm">
            <input type="radio" name={`${id}-mode`} checked={state.toolsMode === m} onChange={() => { onTouch(); set({ toolsMode: m }); }} className={cn("accent-primary", FOCUS)} />{label}
          </label>
        ))}
      </div>
      {state.toolsMode === "all" && showBlocked && (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2"><span className="text-xs font-medium">{say.blocked}</span>{blockedMark}</div>
          <ToolGrid known={knownTools} checked={state.blocked} onToggle={(t) => { onTouch(); set({ blocked: flip(state.blocked, t) }); }} />
        </div>
      )}
      {state.toolsMode === "only" && (
        <>
          <ToolGrid known={knownTools} checked={state.tools} onToggle={(t) => { onTouch(); set({ tools: flip(state.tools, t) }); }} />
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${id}-mcp`} className="text-xs font-medium">{say.mcp}</label>
            <Input id={`${id}-mcp`} value={draft} placeholder="mcp__github__create_issue" spellCheck={false} autoComplete="off" className="font-mono"
              aria-invalid={!!mcpError} aria-describedby={describe(`${id}-mcp`, mcpError)} onChange={(e) => setDraft(e.target.value)} onBlur={commit}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); commit(); } }} />
            <Hint id={`${id}-mcp`}>{say.mcpHint}</Hint>
            <ErrorText id={`${id}-mcp`} error={mcpError} />
            {state.mcp.length > 0 && (
              <ul className="flex flex-wrap gap-1.5">
                {state.mcp.map((m) => (
                  <li key={m} className={cn("inline-flex items-center gap-1 rounded-sm bg-foreground/[0.06] py-0.5 pr-0.5 pl-1.5 font-mono text-xs", !MCP_RE.test(m) && "bg-tone-danger-bg text-tone-danger-fg")}>
                    {m}
                    <button type="button" aria-label={say.remove(m)} onClick={() => set({ mcp: state.mcp.filter((x) => x !== m) })} className={cn("rounded-sm p-0.5 hover:bg-accent", FOCUS)}><X aria-hidden className="size-3" /></button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </Group>
  );
}
