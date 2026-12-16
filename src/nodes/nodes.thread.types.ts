/** One message in a node's two-way conversation: a report the node sent, or a reply the laptop's manager (or the owner) sent back. */
export interface ThreadMessage {
  id: string;
  /** "in" = a report from the node; "out" = a message from this laptop. */
  dir: "in" | "out";
  /** The report kind (progress, done, blocker, ask, approval, alert); "reply" for a laptop message. */
  kind: string;
  title: string;
  body: string;
  /** The writer's label (a manager's name, or the node name). */
  from: string;
  /** Epoch ms. */
  at: number;
  /** A laptop message the owner wrote themself, not a manager. */
  byOwner?: boolean;
}

/** One page of the conversation, oldest first within the page; `next` is the cursor for the page before it (null when there is none). */
export interface NodeThread { untrusted: true; notice: string; messages: ThreadMessage[]; next: string | null }
/** A node's conversation with its principal; `principal` is null on a machine that is not a node. */
export interface PrincipalThread extends NodeThread { principal: string | null }
