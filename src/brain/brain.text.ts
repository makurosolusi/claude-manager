// Text rules of one note. Pure and node-free.
import { BRAIN_CAPS } from "./brain.types.ts";

/** Text that looks like a credential; such text never enters the brain. */
export const SECRET_TEXT_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{20,}/, // OpenAI / Anthropic style keys
  /\bAKIA[0-9A-Z]{16}\b/, // AWS access key id
  /\bgh[pousr]_[A-Za-z0-9]{30,}/, // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/, // Slack
  /\bAIza[0-9A-Za-z_-]{35}/, // Google API key
  /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/i, // Authorization header value
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./, // JWT
  /\b(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)\s*[:=]\s*\S{6,}/i,
  /[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i, // credentials in a URL
];

export const looksSecret = (text: string) => SECRET_TEXT_PATTERNS.some((re) => re.test(text));

/** One line, no comment markers, single spaces, trimmed. `\s` also covers U+2028/U+2029. */
export function sanitizeText(text: string): string {
  let t = String(text).replace(/\s+/g, " ");
  while (/<!--|-->/.test(t)) t = t.replace(/<!--|-->/g, "");
  return t.replace(/\s+/g, " ").trim();
}

/** Sanitized text, or the reason it can't be used. */
export function checkText(text: string, max: number = BRAIN_CAPS.itemChars): { text: string } | { reason: string } {
  if (typeof text !== "string") return { reason: "text must be a string" };
  const t = sanitizeText(text);
  if (!t) return { reason: "text is empty" };
  if (t.length > max) return { reason: `text is over ${max} characters` };
  if (looksSecret(t)) return { reason: "text looks like a secret" };
  return { text: t };
}
