import { Server } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";

const STEPS = [
  "Make sure you can ssh to the machine without a password prompt (a Host entry in ~/.ssh/config works best).",
  "Install claude-manager there and sign in to Claude on it.",
  "Add it here: Test connection shows what the remote says, then Save.",
] as const;

/** The first-run screen: what a remote is and the three steps to add one. */
export function RemotesEmpty({ onAdd }: { onAdd: () => void }) {
  return (
    <div className="flex flex-col gap-3">
      <EmptyState icon={Server} title="No remotes yet" line="A remote is another machine you reach over SSH. Its managers report here, and its dashboard opens from this page." action={{ label: "Add a remote", onClick: onAdd }} />
      <ol className="mx-auto flex max-w-xl list-decimal flex-col gap-1.5 pl-6 text-sm text-muted-foreground">{STEPS.map((s) => <li key={s}>{s}</li>)}</ol>
    </div>
  );
}
