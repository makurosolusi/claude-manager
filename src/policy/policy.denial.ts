// What the owner is told when a guard stopped one step, by kind. No imports: the web chat reads this as well as the hook.

/** What the agent is told when it touches the owner's Claude connection list (policy.connection.ts). */
export const CONNECTION_GUARD_MESSAGE =
  "claude-manager: this is the claude-manager Claude connection list (the owner's API tokens for every chat on this host), not a project secret. Do not read or write it. Ask the owner to change it in Settings › Claude › Connections.";

/** `connection`: the owner's sign-in keys file; `guard`: another claude-manager rule that gave the agent its own message. */
export type DenialKind = "connection" | "guard";

/** The kind of denial an agent message (a tool result's text) comes from; null when it is no claude-manager guard message. */
export function denialKind(text: string | undefined): DenialKind | null {
  if (!text) return null;
  if (text.includes("claude-manager Claude connection list")) return "connection";
  return text.includes("claude-manager:") ? "guard" : null;
}

/** The plain-words reason shown to the owner for `kind`; `tool` is the tool that was stopped. */
export function denialText(kind: DenialKind, tool: string): string {
  return kind === "connection"
    ? "Stopped one step that could read your saved sign-in keys. Nothing was read."
    : `Stopped one ${tool || "tool"} step: a claude-manager safety rule does not allow it.`;
}
