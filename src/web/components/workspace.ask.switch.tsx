import { useId } from "react";
import { KeyHint } from "@/components/ui/key.hint.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { ariaKeys, useKeyLabel } from "@/lib/shortcuts.keys.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { ask: "Ask", do: "Do it", tip: "Ask: only a question, not filed as a task. Do it: work to be done.", group: "This message is" },
  { ask: "Tanya", do: "Kerjakan", tip: "Tanya: hanya pertanyaan, tidak dicatat sebagai tugas. Kerjakan: pekerjaan yang harus dilakukan.", group: "Pesan ini" },
);
const CHOICES = ["ask", "do"] as const;

/** What the message is: a question (the host does not file it as a task request) or work. */
export function AskSwitch({ question, onChange }: { question: boolean; onChange: (question: boolean) => void }) {
  const name = useId();
  const t = SAY();
  useKeyLabel("question"); // draws the switch again when the key changes, for `aria-keyshortcuts`
  return (
    <Tooltip side="top" content={<span className="flex items-center gap-2">{t.tip}<KeyHint id="question" /></span>}>
      <span role="radiogroup" aria-label={t.group} aria-keyshortcuts={ariaKeys("question")} className="inline-flex items-center rounded-lg bg-muted p-0.5 max-sm:p-0">
        {CHOICES.map((value) => (
          <label key={value}className="relative inline-flex h-7 cursor-pointer items-center justify-center rounded-md border border-transparent px-2 text-[13px] whitespace-nowrap text-muted-foreground hover:text-foreground has-checked:border-border has-checked:bg-background has-checked:font-medium has-checked:text-foreground has-focus-visible:outline-2 has-focus-visible:outline-solid has-focus-visible:outline-ring max-sm:h-11 max-sm:min-w-11">
            <input type="radio" name={name} value={value} checked={question === (value === "ask")} onChange={() => onChange(value === "ask")} className="sr-only" />{t[value]}
          </label>
        ))}
      </span>
    </Tooltip>
  );
}
