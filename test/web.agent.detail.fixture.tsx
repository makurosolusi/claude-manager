import type { AgentDetail } from "../src/server/agents.types.ts";
import { AgentForm } from "../src/web/components/agent.form.tsx";

const tiers = { think: "claude-opus-5-5", work: "claude-sonnet-5-5", basic: "claude-haiku-5-5" };

/** The edit form with fixed props, for markup assertions. */
export const EditorFixture = ({ agent }: { agent: AgentDetail }) => <AgentForm agent={agent} tiers={tiers} knownTools={["Agent", "Read", "Edit"]} etag="e1" onReload={() => {}} />;
