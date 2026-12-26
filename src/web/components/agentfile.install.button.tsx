import { useRef, type ChangeEvent, type ReactNode } from "react";
import { offerAgentFile, readAgentFile } from "@/lib/agentfile.drop.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ install: "Install agent file…" }, { install: "Pasang file agent…" });

/** "Install agent file…": the file picker (any name; the content decides) feeding the install dialog. Keep `input` mounted while the menu is closed. */
export function useAgentFilePicker(): { label: string; pick: () => void; input: ReactNode } {
  const input = useRef<HTMLInputElement>(null);
  async function picked(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // Reset first so choosing the same file again fires change again.
    e.target.value = "";
    if (file) offerAgentFile(await readAgentFile(file));
  }
  return {
    label: SAY().install,
    pick: () => input.current?.click(),
    input: <input ref={input} type="file" tabIndex={-1} aria-hidden className="hidden" onChange={(e) => void picked(e)} />,
  };
}
