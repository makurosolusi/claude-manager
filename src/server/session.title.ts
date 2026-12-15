import { titleText } from "../control/message.mark.ts";
import type { TitleSource } from "./dashboard.types.ts";

/** Longest title made from a prompt; longer prompts end in "…". */
export const TITLE_CHARS = 80;
/** Role of a session recorded without a named main agent. */
const DEFAULT_ROLE = "main";

/** Raw inputs of a row's title, as the sessions query returns them. */
export interface TitleInputs { title: string | null; first_prompt: string | null; first_tool: string | null; main_agent: string | null; project_cwd: string | null }

/** First prompt as one line: a command's sender mark and markup tags (slash-command wrappers, reminders) dropped, whitespace collapsed, capped at TITLE_CHARS characters. */
export function promptLine(text: string | null): string {
  const line = titleText(text ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  const chars = Array.from(line); // code points, so an emoji or other astral character is never split in half
  return chars.length > TITLE_CHARS ? `${chars.slice(0, TITLE_CHARS - 1).join("").trimEnd()}…` : line;
}

/** Last folder of a project path ("web" for "/home/a/acme/web"). */
const folder = (cwd: string | null) => cwd?.replace(/\/+$/, "").split("/").pop() || null;

/**
 * A session's display title: Claude's own title, else its first prompt (only when `storePromptText` is on: turning it off
 * also hides prompt text stored before), else "<role> in <project> · <first tool>". Never empty.
 */
export function deriveTitle(r: TitleInputs, storePromptText: boolean): { title: string; title_source: TitleSource } {
  const own = titleText(r.title ?? "").trim();
  if (own) return { title: own, title_source: "claude" };
  const prompt = storePromptText ? promptLine(r.first_prompt) : "";
  if (prompt) return { title: prompt, title_source: "prompt" };
  const where = folder(r.project_cwd);
  const title = `${r.main_agent || DEFAULT_ROLE}${where ? ` in ${where}` : ""}${r.first_tool ? ` · ${r.first_tool}` : ""}`;
  return { title: title.charAt(0).toUpperCase() + title.slice(1), title_source: "derived" };
}
