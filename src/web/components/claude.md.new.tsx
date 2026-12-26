import { useState } from "react";
import { TAP } from "@/components/claude.ui.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { Select } from "@/components/ui/select.tsx";

/** Same rule as the server's MD_NAME_RE (md.write.ts), which decides. */
const NAME_PATTERN = "[a-z0-9][a-z0-9\\-]{0,63}";

export const newLabel = (kind: "skill" | "command") => (kind === "skill" ? "New skill" : "New command");

/** "New skill" / "New command": a button that opens a small name form; Project scope only when a project is chosen. */
export function NewMdForm({ kind, hasProject, busy, onCreate }: {
  kind: "skill" | "command"; hasProject: boolean; busy: boolean; onCreate: (scope: "user" | "project", name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"user" | "project">("user");
  if (!open) return <div><Button size="xs" disabled={busy} onClick={() => setOpen(true)} className={TAP}>{newLabel(kind)}</Button></div>;
  return (
    <form className="flex flex-wrap items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); onCreate(scope, name); setOpen(false); setName(""); }}>
      <Input
        aria-label={`${kind} name`} placeholder="my-name" value={name} required pattern={NAME_PATTERN} maxLength={64} disabled={busy}
        onChange={(e) => setName(e.target.value)} className="h-11 w-44 font-mono sm:h-8"
      />
      <Select label="Scope" value={scope} disabled={busy} onChange={(e) => setScope(e.target.value as "user" | "project")}>
        <option value="user">User</option>
        {hasProject && <option value="project">Project</option>}
      </Select>
      <Button type="submit" size="xs" disabled={busy} className={TAP}>Create file</Button>
      <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={() => setOpen(false)} className={TAP}>Cancel</Button>
    </form>
  );
}
