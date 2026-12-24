// The wire shapes of /api/ideas: the owner's unsent ideas. The web page imports this file, so nothing here may need Bun or node.

import type { DraftImage } from "../web/lib/chat.draft.ts";

export const IDEAS_API = "/api/ideas";
/** Longest text of one idea (characters). A longer one is refused, never cut. */
export const IDEA_TEXT_MAX = 100_000;
/** A deleted idea stays restorable this long. */
export const IDEA_KEEP_DELETED_DAYS = 30;

/** A stored picture: `GET /api/ideas/pictures/<sha>` serves it. */
export interface IdeaPicture { sha: string; mime: string; name?: string; thumb?: string; bytes: number }

export interface Idea {
  id: string;
  /** The project folder, or "" for a box without a project (in privacy mode a `~/…` or `[path …]` name). */
  project: string;
  text: string;
  pos: number;
  /** Goes up when text or pictures change; `PATCH` sends it back as `If-Match`. */
  rev: number;
  createdAt: number;
  updatedAt: number;
  discussedAt: number | null;
  sentUuid: string | null;
  deletedAt: number | null;
  pictures: IdeaPicture[];
  /** Privacy mode changed `text`: it must not be edited or discussed, or the masked paths would be saved back. */
  masked?: true;
}

/** A picture to keep: a stored one by `sha`, else a staged upload by its `id`. Sending both survives either being gone. */
export interface IdeaPictureInput { id?: string; sha?: string; name?: string; thumb?: string }

/**
 * `POST /api/ideas`. The client makes `id`: the same request again is answered 200 with the stored idea; the same `id` with other
 * content, or one already discussed or deleted, is a 409 (save it under a new `id`).
 */
export interface IdeaCreate { id: string; root: string; text: string; pictures?: IdeaPictureInput[] }

/** `PATCH /api/ideas/:id`. `text` and `pictures` need `If-Match: <rev>`. */
export interface IdeaPatch {
  text?: string;
  pictures?: IdeaPictureInput[];
  /** Move right after this idea of the same project; null = first. */
  after?: string | null;
  root?: string;
  discussed?: boolean;
  sentUuid?: string;
  deleted?: false;
}

/** `GET /api/ideas?root=` (root "" = the box without a project). */
export interface IdeaList { open: Idea[]; discussed: Idea[]; deleted: Idea[] }
/** What `POST`, `PATCH` and `DELETE` answer. */
export interface IdeaAnswer { idea: Idea }
/** A 409: the stored idea as it is now. */
export interface IdeaConflictAnswer { error: string; idea: Idea }
/** `POST /api/ideas/:id/take` (send `{}` as JSON): the pictures staged again for the box. `expired`: the stored file is gone. */
export interface IdeaTake { text: string; rev: number; images: (DraftImage & { sha: string })[] }
