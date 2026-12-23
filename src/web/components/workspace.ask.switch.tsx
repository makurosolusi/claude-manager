import { useId } from "react";
import { Tooltip } from "@/components/ui/tooltip.tsx";

const CHOICES = [{ value: "ask", label: "Ask" }, { value: "do", label: "Do it" }] as const;
const TIP = "Ask: only a question, not filed as a task. Do it: work to be done.";

/** What the message is: a question (the host does not file it as a task request) or work. */
export function AskSwitch({ question, onChange }: { question: boolean; onChange: (question: boolean) => void }) {
  const name = useId();
  return (
    <Tooltip side="top" content={TIP}>
      <span role="radiogroup" aria-label="This message is" className="inline-flex items-center rounded-lg bg-muted p-0.5 max-sm:p-0">
        {CHOICES.map((c) => (
          <label key={c.value} className="relative inline-flex h-7 cursor-pointer items-center justify-center rounded-md border border-transparent px-2 text-[13px] whitespace-nowrap text-muted-foreground hover:text-foreground has-checked:border-border has-checked:bg-background has-checked:font-medium has-checked:text-foreground has-focus-visible:outline-2 has-focus-visible:outline-solid has-focus-visible:outline-ring max-sm:h-11 max-sm:min-w-11">
            <input type="radio" name={name} value={c.value} checked={question === (c.value === "ask")} onChange={() => onChange(c.value === "ask")} className="sr-only" />{c.label}
          </label>
        ))}
      </span>
    </Tooltip>
  );
}
