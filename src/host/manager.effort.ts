import { ROLE_EFFORTS } from "../config/config.roles.ts";
import type { LiveChild } from "./manager.types.ts";

// The effort level a chat's child runs on: what the owner typed to Claude Code himself. See `ManagerRegistry.setEffort`.

/** Keeps a `/effort` or `/model` of his until its turn ends. Only a turn Claude Code got exactly as typed runs as a command. */
export function noteSlash(live: LiveChild, uuid: string, sent: string): void {
  if (/^\/(effort|model)(\s|$)/.test(sent)) (live.slash ??= new Map()).set(uuid, sent);
}

/** The pick after his command: a level, null for `auto`, undefined when it changes nothing. */
export function typedEffort(text: string): string | null | undefined {
  const word = /^\/effort\s+(\S+)\s*$/.exec(text)?.[1];
  if (word === "auto") return null;
  return word && ROLE_EFFORTS.includes(word) ? word : undefined;
}
