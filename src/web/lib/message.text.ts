/** One piece of a chat message: plain text, an inline `code` span, or a fenced code block. Rendered as text nodes only, never as HTML. */
export type Segment =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  /** `closed` is false for a fence still streaming (or never closed): it runs to the end of the message. */
  | { kind: "fence"; lang: string; code: string; closed: boolean };

// A fence line: up to 3 spaces, ```, then an info string without backticks (```a``` on one line stays text).
const FENCE = /^ {0,3}```([^`]*)$/;
// Single backticks only: a run like ```x``` stays text instead of becoming `` + code + ``.
const INLINE = /(?<!`)`([^`\n]+)`(?!`)/g;

function pushInline(text: string, out: Segment[]): void {
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push({ kind: "text", text: text.slice(last, m.index) });
    out.push({ kind: "code", text: m[1]! });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
}

/** Splits message text into text, inline code and fenced blocks (no markdown beyond that, by design). */
export function splitMessage(text: string): Segment[] {
  const out: Segment[] = [];
  let buf: string[] = [];
  let fence: { lang: string; lines: string[] } | null = null;
  const flush = () => {
    if (buf.length) pushInline(buf.join("\n"), out);
    buf = [];
  };
  for (const line of text.split("\n")) {
    const m = FENCE.exec(line);
    if (fence) {
      if (m && m[1]!.trim() === "") {
        out.push({ kind: "fence", lang: fence.lang, code: fence.lines.join("\n"), closed: true });
        fence = null;
      } else fence.lines.push(line);
    } else if (m) {
      flush();
      fence = { lang: m[1]!.trim(), lines: [] };
    } else buf.push(line);
  }
  if (fence) out.push({ kind: "fence", lang: fence.lang, code: fence.lines.join("\n"), closed: false });
  flush();
  return out;
}
