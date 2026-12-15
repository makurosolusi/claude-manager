import { join } from "node:path";
import { appDir } from "../app.paths.ts";

/** Kinds of feedback, as the server's API v1 takes them. */
export const FEEDBACK_KINDS = ["bug", "idea", "question"] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
/** Statuses an admin sets with `feedback triage`. */
export const FEEDBACK_STATUSES = ["new", "accepted", "duplicate", "done", "rejected"] as const;

/** Server limits (PLAN/plan.feedback.md): the client cuts to them before sending. */
export const TITLE_MAX = 120;
export const BODY_MAX = 8000;
/** Default server; override with the `feedbackUrl` config key. */
export const DEFAULT_FEEDBACK_URL = "https://cm-feedback.malikkurosaki.com";
/** The argument of a node's `nodes feedback-url` that puts the built-in server back (a URL never equals it). */
export const FEEDBACK_URL_DEFAULT = "default";
/** Vault names of the device token (send) and the admin token (inbox, triage). */
export const DEVICE_TOKEN_NAME = "cm-feedback-token";
export const ADMIN_TOKEN_NAME = "cm-feedback-admin";
/** Vault name of the JSON map device name -> token that Generate makes, so a later remote can rebuild the server line. */
export const DEVICE_MAP_NAME = "cm-feedback-devices";
/** Hint doctor and the CLI show when the device token is missing. */
// Literal on purpose: the guide test runs every `claude-manager …` string in the source through the real parser.
export const TOKEN_HINT = "add with `claude-manager secret set cm-feedback-token`";
/** Same, for the admin token. */
export const ADMIN_HINT = "add with `claude-manager secret set cm-feedback-admin`";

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
