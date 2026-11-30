import { MdTab } from "@/components/claude.md.tab.tsx";

/** Commands tab: a thin wrapper over the shared Skills/Commands list. */
export const CommandsTab = ({ project, readOnly, q }: { project: string | undefined; readOnly: boolean; q?: string }) => <MdTab kind="command" project={project} readOnly={readOnly} q={q} />;
