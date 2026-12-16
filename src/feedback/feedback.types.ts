import { join } from "node:path";
import { appDir } from "../app.paths.ts";

/** Kinds of feedback, as the server's API v1 takes them. */
export const FEEDBACK_KINDS = ["bug", "idea", "question"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
/** Inbox filters the server takes (`mine` = items this reader holds). */
export const INBOX_STATUSES = ["new", "claimed", "done", "mine"] as const;
/** What a reader does to one inbox item. */
export const INBOX_ACTIONS = ["take", "release", "resolve"] as const;
export type InboxAction = (typeof INBOX_ACTIONS)[number];
/** Longest resolve note the client sends. */
export const NOTE_MAX = 1000;

/** Server limits (PLAN/plan.feedback.md): the client cuts to them before sending. */
export const TITLE_MAX = 120;
export const BODY_MAX = 8000;
/** Default server; override with the `feedbackUrl` config key. */
export const DEFAULT_FEEDBACK_URL = "https://cm-feedback.malikkurosaki.com";
/** The argument of a node's `nodes feedback-url` that puts the built-in server back (a URL never equals it). */
export const FEEDBACK_URL_DEFAULT = "default";
/** Vault name of the one optional setting: the reader token that opens the inbox. */
export const READER_TOKEN_NAME = "cm-feedback-reader";
/** Used for the inbox when no reader token is stored (the server also takes its admin token as a reader). */
export const ADMIN_TOKEN_NAME = "cm-feedback-admin";
/** Legacy: an old device token is still sent as Bearer when stored, so a server from before the open inbox keeps accepting reports. Nothing sets it any more except an old laptop's `nodes feedback-token`. */
export const DEVICE_TOKEN_NAME = "cm-feedback-token";
/** Legacy: the device map of the removed Generate; kept only so the vault protects the old entry. */
export const DEVICE_MAP_NAME = "cm-feedback-devices";
/** Hint the CLI shows when the inbox needs the reader token. */
// Literal on purpose: the guide test runs every `claude-manager …` string in the source through the real parser.
export const READER_HINT = "add with `claude-manager secret set cm-feedback-reader`";
/** Bounds of the project key (the server takes 80 characters of A-Za-z0-9._~-). */
export const PROJECT_KEY_MAX = 80;
/** Projects one inbox read asks for; a machine knows few, this keeps the query short. */
export const PROJECTS_MAX = 50;

export const SEND_TIMEOUT_MS = 10_000;
/** Host retry period and its backoff ceiling. */
export const RETRY_EVERY_MS = 600_000;
export const BACKOFF_MAX_MS = 21_600_000;
/** Rows kept in the queue; the oldest go first. */
export const QUEUE_CAP = 200;
/** Titles shown in the session-start block. */
export const BLOCK_TITLES = 3;
/** A cached new-items count older than this is not shown. */
export const CACHE_MAX_AGE_MS = 86_400_000;

export const feedbackDir = () => join(appDir(), "feedback");
/** Count of new items the host last saw, read by the session-start hook (no sqlite, no network). */
export const cachePath = () => join(feedbackDir(), "new.json");
