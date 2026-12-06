import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { cn } from "@/lib/cn.ts";
import type { ManagerMark } from "@/lib/workspace.manager.mark.ts";

/** A manager's bot face (16 px) on a tile tinted by its division colour; the label is its tooltip and accessible name. */
export function ManagerMarkFace({ mark, className }: { mark: ManagerMark; className?: string }) {
  return (
    <span role="img" aria-label={mark.label} title={mark.label} className={cn("inline-flex size-5 flex-none items-center justify-center rounded-full", mark.tile, className)}>
      <AgentAvatar role={mark.role} icon={mark.icon} size={16} manager decorative />
    </span>
  );
}
