import { KINDS } from "./nodes.types.ts";

// ESC sequences (CSI, OSC up to BEL or ST, two-byte), then any remaining C0/C1 control character.
// eslint-disable-next-line no-control-regex -- stripping control characters is the point
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[@-_]/g;
// eslint-disable-next-line no-control-regex -- same
const CONTROLS = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g;
const WHITESPACE = new RegExp("[\\t\\r\\n\\u2028\\u2029]+", "g");
/** Zero-width and text-direction (bidi) characters: they can make one name or title read as another. */
export const INVISIBLE = /[​-‏‪-‮⁦-⁩﻿]/g;

/** One safe line of node-written text: escapes and control characters removed, newlines and tabs as single spaces, cut to `max` with "…". */
export function cleanLine(s: string, max: number): string {
  const line = String(s).replace(ESCAPES, "").replace(WHITESPACE, " ").replace(CONTROLS, "").replace(INVISIBLE, "").trim();
  return line.length > max ? `${line.slice(0, Math.max(0, max - 1))}…` : line;
}

/** The kind when it is a known one, otherwise "unknown" (a node's text never picks what the laptop prints). */
export const cleanKind = (k: unknown): string => ((KINDS as readonly unknown[]).includes(k) ? (k as string) : "unknown");
