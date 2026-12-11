import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { ARCHIVE_EMPTY_SESSIONS, loadConfigSync } from "../config/config.store.ts";
import { titleInputs, type SessionPageRow } from "../db/sessions.repository.ts";
import type { SessionListRow, SessionRow } from "./dashboard.types.ts";
import { HttpError } from "./filter.params.ts";
import { STATUS } from "./policy.api.ts";
import { maskTitle, privateSession } from "./privacy.state.ts";
import { deriveTitle, type TitleInputs } from "./session.title.ts";

/** `archiveEmpty` and the effective `storePromptText`; a broken config.json is the server's fault (500), not the request's. */
export function configured(): { archiveEmpty: boolean; storePromptText: boolean } {
  try {
    const config = loadConfigSync();
    return { archiveEmpty: ARCHIVE_EMPTY_SESSIONS, storePromptText: config.storePromptText };
  } catch (err) {
    if (err instanceof CliError) throw new HttpError(STATUS.internal, err.message);
    throw err;
  }
}

/** Title of a row whose paths are already masked; the prompt is masked before deriveTitle cuts it, so a path is never cut where the mask could no longer see it. */
function titled<T extends Pick<TitleInputs, "title" | "main_agent" | "project_cwd">>(shown: T, raw: Pick<TitleInputs, "first_prompt" | "first_tool">, storePromptText: boolean) {
  const { title, title_source } = deriveTitle({ ...shown, first_prompt: maskTitle(raw.first_prompt), first_tool: raw.first_tool }, storePromptText);
  return { ...shown, title: maskTitle(title), title_source };
}

/** A page row as the page may see it: paths masked first, then the title derived from what is left, so privacy mode never shows a folder or path the row hides. */
export function listRow({ first_prompt, first_tool, ...row }: SessionPageRow, storePromptText: boolean): SessionListRow {
  return titled(privateSession(row), { first_prompt, first_tool }, storePromptText);
}

/** One session (the detail endpoint) as the page may see it, with the same derived title as its list row. */
export function detailRow(db: Database, session: SessionRow): SessionRow {
  const shown = privateSession(session);
  if (shown.title?.trim()) return shown;
  const { storePromptText } = configured();
  return titled(shown, titleInputs(db, session.id, storePromptText), storePromptText);
}
