import { withoutLabels } from "../attachments/picture.marks.ts";
import { withoutBriefing } from "../control/message.mark.ts";
import { ownWords } from "../policy/own.words.ts";
import { APP_MARK } from "../policy/policy.orders.delivered.ts";
import { parsePeer } from "./peer.message.ts";

// A message sent while Claude was working is no user line of the transcript: it is a `queued_command` attachment, at the place where it
// was read. The chat shows it as the user line it stands for, under the id it was sent with (the live echo's id, so it is one message).

type Json = Record<string, any>; // transcript entries are untyped, internal to Claude Code and change between versions

/** The user line a `queued_command` entry stands for; null for what only the machine wrote (a notification, a meta line, another origin). */
export function queuedTurn(e: Json): Json | null {
  const a = e.attachment as Json;
  if (a.isMeta || (a.commandMode && a.commandMode !== "prompt") || (a.origin && a.origin.kind !== "human")) return null;
  const c = withoutLabels(a.prompt);
  const text = typeof c === "string" ? c : Array.isArray(c) ? c.filter((b: Json) => b?.type === "text").map((b: Json) => String(b.text ?? "")).join("\n") : "";
  const said = withoutBriefing(text).trim();
  // A turn under the app's mark may be his message behind a note (turn.parts.ts splits it), and a peer's is drawn as theirs, as on a user line.
  if (!said.startsWith(APP_MARK) && !parsePeer(said) && ownWords(said) === null) return null;
  return { type: "user", uuid: a.source_uuid || e.uuid, parentUuid: e.parentUuid, timestamp: e.timestamp, message: { content: a.prompt } };
}
