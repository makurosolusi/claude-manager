import { useRef } from "react";
import { FileUp } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { offerAgentFile, readAgentFile } from "@/lib/agentfile.drop.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ install: "Install agent file…" }, { install: "Pasang file agent…" });

/** "Install agent file…": the file picker (any name; the content decides) feeding the install dialog. */
export function AgentFileButton() {
  const input = useRef<HTMLInputElement>(null);
  async function picked(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // Reset first so choosing the same file again fires change again.
    e.target.value = "";
    if (file) offerAgentFile(await readAgentFile(file));
  }
  return (
    <>
      <Button type="button" variant="outline" onClick={() => input.current?.click()}><FileUp aria-hidden />{SAY().install}</Button>
      <input ref={input} type="file" tabIndex={-1} aria-hidden className="hidden" onChange={(e) => void picked(e)} />
    </>
  );
}
