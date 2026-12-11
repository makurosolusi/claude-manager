import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename } from "node:path";
import { maskText } from "../claude/secret.mask.ts";
import { cleanLine } from "../nodes/nodes.text.ts";
import { BODY_MAX, TITLE_MAX } from "./feedback.types.ts";

export interface RedactCtx {
  /** Vault values readable without a prompt. */
  secrets?: string[];
  /** The caller's project root; its folder name and the user's home name become `<project>`. */
  project?: string;
  /** Folder names of every other project claude-manager knows. */
  names?: string[];
  /** The home directory; defaults to the process one. */
  home?: string;
}

const MIN_SECRET = 6;
const MIN_NAME = 3;
/** The product's own name stays readable: feedback is about it. */
const KEEP = new Set(["claude-manager", "claude", "manager"]);
const SEG = "[\\p{L}\\p{N}_.@+~-]";
// Quoted paths (spaces allowed), then `~/` and POSIX paths of two or more segments (Unicode letters allowed), then Windows drive
// paths. A URL's "//host/path" is not a path: a letter, digit, colon or slash right before the "/" rules it out.
const PATH = new RegExp([
  "([\"'`])(?:~/|/|[A-Za-z]:[\\\\/])[^\"'`\\n]*[/\\\\ ][^\"'`\\n]*\\1",
  `(?<![\\p{L}\\p{N}_:/.~-])~/${SEG}+(?:/${SEG}*)*`,
  `(?<![\\p{L}\\p{N}_:/.~-])/(?:${SEG}+/)+${SEG}*`,
  "\\b[A-Za-z]:\\\\(?:[^\\s\\\\'\"`<>]+\\\\?)+",
].join("|"), "gu");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Removes secrets, absolute paths, and the home and project names from text that is about to leave this machine. */
export function redact(text: string, ctx: RedactCtx = {}): string {
  let out = text;
  for (const s of ctx.secrets ?? []) if (s.length >= MIN_SECRET) out = out.split(s).join("***");
  out = out.replace(PATH, "<path>");
  const names = [ctx.project ? basename(ctx.project) : "", basename(ctx.home ?? homedir()), ...(ctx.names ?? [])]
    .filter((n) => n.length >= MIN_NAME && !KEEP.has(n.toLowerCase()));
  for (const n of new Set(names)) out = out.replace(new RegExp(`(?<![\\w-])${escape(n)}(?![\\w-])`, "gi"), "<project>");
  return maskText(out, { prose: true }).text;
}

/** Redacted, cleaned and cut to the server's limits. A title is one line; a body keeps its newlines. */
export function redactFeedback(title: string, body: string, ctx: RedactCtx): { title: string; body: string } {
  return {
    title: cleanLine(redact(title, ctx), TITLE_MAX),
    body: redact(body, ctx).slice(0, BODY_MAX),
  };
}

/** Same kind and the same title, up to case, punctuation and spacing, give the same fingerprint. */
export function fingerprint(kind: string, title: string): string {
  const norm = title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  return createHash("sha256").update(`${kind}\n${norm}`).digest("hex").slice(0, 32);
}
