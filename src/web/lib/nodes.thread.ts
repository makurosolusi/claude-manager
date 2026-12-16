import type { NodeThread, PrincipalThread, ThreadMessage } from "../../nodes/nodes.thread.types.ts";
import { withQuery } from "./api.client.ts";
import { nodePathOf } from "./nodes.client.ts";
import { apiJson } from "./workspace.files.ts";

export type { NodeThread, PrincipalThread, ThreadMessage };
/** Loads one page of a conversation (the newest, or the one before `before`). */
export type ThreadPager = (q: { limit: number; before?: string }) => Promise<NodeThread>;

/** Lines of a message shown before "Show more". */
export const THREAD_CLAMP_LINES = 6;
/** Characters per line below which a text is not assumed to wrap (before it is measured). */
const CHARS_PER_LINE = 80;

/** One page of a node's conversation: the newest, or the one before the `before` cursor. */
export const fetchNodeThread = (name: string, q: { limit?: number; before?: string } = {}) =>
  apiJson<NodeThread>("GET", withQuery(nodePathOf(name, "/thread"), { ...q }));

/** One page of this node's conversation with its principal (the laptop); `principal` is null on a machine that is not a node. */
export const fetchPrincipalThread = (q: { limit?: number; before?: string } = {}) =>
  apiJson<PrincipalThread>("GET", withQuery(nodePathOf("_principal", "/thread"), { ...q }));

/** True when a message body is long enough to be cut at THREAD_CLAMP_LINES. */
export const isLongBody = (body: string): boolean => body.split("\n").length > THREAD_CLAMP_LINES || body.length > THREAD_CLAMP_LINES * CHARS_PER_LINE;

/** An older page put in front of what is shown, without repeating a message already there. */
export function prependOlder(shown: ThreadMessage[], older: ThreadMessage[]): ThreadMessage[] {
  const have = new Set(shown.map((m) => m.id));
  return [...older.filter((m) => !have.has(m.id)), ...shown];
}

/** The newest page replacing the newest messages shown (a reload), keeping the older pages already loaded. */
export function refreshNewest(shown: ThreadMessage[], newest: ThreadMessage[]): ThreadMessage[] {
  const first = newest[0];
  const older = first ? shown.filter((m) => m.at < first.at) : [];
  return prependOlder(newest, older);
}
