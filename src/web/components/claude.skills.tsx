import { MdTab } from "@/components/claude.md.tab.tsx";

/** Skills tab: a thin wrapper over the shared Skills/Commands list. */
export const SkillsTab = ({ project, readOnly, q }: { project: string | undefined; readOnly: boolean; q?: string }) => <MdTab kind="skill" project={project} readOnly={readOnly} q={q} />;
