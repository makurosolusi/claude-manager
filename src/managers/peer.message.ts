/**
 * Messages another agent (a worker of this session) or another session sends the manager. Claude Code delivers them as
 * "user" turns; none is the owner's words. Pure, shared by the host, the transcript readers and the web.
 */
export interface PeerMessage {
  from: string;
  /** The sender's role or session name, when the message carries one. */
  name: string | null;
  body: string;
  /** From another session, not from a worker of this one. */
  cross: boolean;
}

const PREAMBLE = /^Another Claude session sent a message(?: while you were working)?:\s*/;
const BLOCK = /^<(agent-message|cross-session-message)(\s[^>]*)>([\s\S]*?)<\/\1>/;
/** The next message after a block's harness note. */
const NEXT = /Another Claude session sent a message|<(?:agent|cross-session)-message\s/;
/** An invisible mark that keeps a closing tag quoted in a body from ending its block; `parsePeer` takes it out again. */
const GUARD = String.fromCharCode(0x2063);
const CLOSING = /<(?=\/(?:agent|cross-session)-message>)/g;
const GUARDED = new RegExp(`<${GUARD}(?=/)`, "g");
const attr = (attrs: string, key: string): string | null => new RegExp(`\\s${key}="([^"]*)"`).exec(attrs)?.[1] || null;

/**
 * The messages of a turn that holds nothing else, else null. Behind Claude Code's preamble, what follows a block is its
 * note to the model; without it the whole text must be blocks, so an owner who only quotes a tag keeps the line.
 */
export function parsePeer(text: string): PeerMessage[] | null {
  const found: PeerMessage[] = [];
  let rest = text.trim();
  const delivered = PREAMBLE.test(rest);
  while (rest) {
    const block = BLOCK.exec(rest.replace(PREAMBLE, ""));
    const from = block && attr(block[2]!, "from");
    if (!block || !from) return null;
    found.push({ from, name: attr(block[2]!, "name"), body: block[3]!.trim().replace(GUARDED, "<"), cross: block[1] === "cross-session-message" });
    rest = rest.replace(PREAMBLE, "").slice(block[0].length).trim();
    if (delivered) {
      const next = rest.search(NEXT);
      rest = next < 0 ? "" : rest.slice(next);
    }
  }
  return found.length ? found : null;
}

/**
 * The one text form of a peer line that states its sender (`origin.kind` "peer"); null for any other origin. A reader
 * that limits text length passes `cut`, applied to the body: cutting the result would lose the closing tag.
 */
export function peerText(origin: unknown, cut: (body: string) => string = (body) => body): string | null {
  const o = origin as { kind?: unknown; from?: unknown; name?: unknown; body?: unknown } | null | undefined;
  if (o?.kind !== "peer" || typeof o.from !== "string" || typeof o.body !== "string") return null;
  const clean = (s: string) => s.replace(/["<>]/g, "");
  const name = typeof o.name === "string" && o.name ? ` name="${clean(o.name)}"` : "";
  return `<agent-message from="${clean(o.from)}"${name}>\n${cut(o.body).replace(CLOSING, `<${GUARD}`)}\n</agent-message>`;
}

/** A transcript row for a model to read ("worker coder: …"), or null when the text is not a peer message. */
export const peerRow = (text: string): string | null =>
  parsePeer(text)?.map((p) => `${p.cross ? "another session" : "worker"}${p.name ? ` ${p.name}` : ""}: ${p.body}`).join("\n") ?? null;
