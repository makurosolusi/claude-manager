import { FolderGit2, Laptop, Server, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/cn.ts";

// A project or a computer named with its picture (docs/plans/marks-everywhere.md). The name is cut, never the picture.
// Names may be another device's: plain text only.

interface NameProps { name: string; /** The tooltip; the name itself when absent. */ title?: string; className?: string }

function Named({ icon: Icon, name, title = name, className }: NameProps & { icon: LucideIcon }) {
  return (
    <span title={title} className={cn("inline-flex min-w-0 items-center gap-1", className)}>
      <Icon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate">{name}</span>
    </span>
  );
}

export const ProjectName = (props: NameProps) => <Named icon={FolderGit2} {...props} />;

export const DeviceName = ({ server, ...props }: NameProps & { server?: boolean }) => <Named icon={server ? Server : Laptop} {...props} />;
