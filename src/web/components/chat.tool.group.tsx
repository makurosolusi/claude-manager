import { ToolSummary } from "@/components/workspace.message.tsx";
import type { ToolCall } from "@/lib/managers.model.ts";

/**
 * Consecutive tool calls as one block. Groundwork: it still shows the one-sentence summary that opens to the calls; the compact
 * group with one-line rows comes in with the next change (task B), which replaces this body and keeps the props.
 */
export const ToolGroup = ({ tools }: { tools: ToolCall[]; hidePaths?: boolean }) => <ToolSummary tools={tools} />;
