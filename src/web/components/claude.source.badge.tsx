import { ToneBadge } from "@/components/tone.badge.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { SCOPE_ICON } from "@/lib/icon.map.ts";

const LABEL: Record<string, string> = {
  managed: "Managed", local: "Local", project: "Project", user: "User", plugin: "Plugin", ancestor: "Ancestor", "claude-manager": "claude-manager",
};
const TONE: Record<string, ToneKey> = { managed: "warning", "claude-manager": "info" };

/** Where a setting, skill or hook comes from; `ours` marks entries claude-manager owns. */
export function SourceBadge({ scope, ours }: { scope: string; ours?: boolean }) {
  const key = ours ? "claude-manager" : scope;
  const Icon = SCOPE_ICON[key] ?? SCOPE_ICON.user!;
  return <ToneBadge tone={TONE[key] ?? "neutral"} icon={Icon}>{LABEL[key] ?? key}</ToneBadge>;
}
