import type { Approval } from "../../host/approvals.ts";

/** What a system card may need from the page: the approvals (live), who answered from which device, read-only mode, manager names. */
export interface SysCtx {
  approvals?: readonly Approval[];
  deviceNames?: Record<string, string>;
  readOnly?: boolean;
  nameOf?: (id: string) => string | undefined;
}

/**
 * A host, CLI or peer message, or a notice, in the chat. Groundwork: it still shows the plain centered line the chat always
 * had; the cards come in with the next change (task A), which replaces this body and keeps the props.
 */
export function SystemMessage(p: { text: string; role: "user" | "notice"; system?: string; at?: number | string | null; summary?: string; ctx?: SysCtx }) {
  return <p role="note" className="mx-auto max-w-full px-2 text-center text-xs break-words text-muted-foreground">{p.text}</p>;
}
