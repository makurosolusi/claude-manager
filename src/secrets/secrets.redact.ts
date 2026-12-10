const MASK = Buffer.from("***");

/** The value as a child could print it without effort: as is, base64 (standard, URL-safe, padded or not), hex (either case), URL-encoded. */
export function valueForms(value: string): Buffer[] {
  const raw = Buffer.from(value, "utf8");
  const b64 = raw.toString("base64");
  const b64url = raw.toString("base64url");
  const forms = [value, b64, b64.replace(/=+$/, ""), b64url, b64url + "=".repeat((4 - (b64url.length % 4)) % 4), raw.toString("hex"), raw.toString("hex").toUpperCase(), encodeURIComponent(value)];
  return [...new Set(forms)].filter(Boolean).map((f) => Buffer.from(f, "utf8"));
}

/**
 * Replaces every occurrence of the value, or of one of its `valueForms`, with `***` in a stream of byte chunks. The last
 * `longest - 1` bytes are held back until the next chunk, so a form split across chunks is still found; other bytes pass unchanged.
 * Limit: only these forms; a child that re-encodes the value otherwise (reversed, ROT13, split by its own text) escapes it.
 */
export class Redactor {
  private carry: Buffer = Buffer.alloc(0);
  private readonly forms: Buffer[];
  private readonly hold: number;
  constructor(value: string) {
    this.forms = valueForms(value);
    this.hold = Math.max(...this.forms.map((f) => f.length)) - 1;
  }

  /** The earliest match at or after `from` (the longest when two start together), or null. */
  private next(buf: Buffer, from: number): { at: number; len: number } | null {
    let best: { at: number; len: number } | null = null;
    for (const f of this.forms) {
      const at = buf.indexOf(f, from);
      if (at >= 0 && (!best || at < best.at || (at === best.at && f.length > best.len))) best = { at, len: f.length };
    }
    return best;
  }

  /** Bytes safe to show now. */
  push(chunk: Uint8Array): Buffer {
    const buf = Buffer.concat([this.carry, chunk]);
    const out: Buffer[] = [];
    let at = 0;
    for (let m = this.next(buf, at); m; m = this.next(buf, at)) {
      out.push(buf.subarray(at, m.at), MASK);
      at = m.at + m.len;
    }
    const keep = Math.min(this.hold, buf.length - at);
    out.push(buf.subarray(at, buf.length - keep));
    this.carry = Buffer.from(buf.subarray(buf.length - keep));
    return Buffer.concat(out);
  }

  /** What is still held back at the end of the stream (it holds no whole form). */
  flush(): Buffer {
    const rest = this.carry;
    this.carry = Buffer.alloc(0);
    return rest;
  }
}
