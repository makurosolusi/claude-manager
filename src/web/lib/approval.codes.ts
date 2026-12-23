// Text of the approval cards that reads the same in every language: codes, what is sent to the manager, a command. Nothing here is
// translated, so the file stays off the DONE list of test/web.lang.test.ts.

/** `Act.verb`: codes that read like English words (answer.risk.ts matches "Install"). approval.sentence.ts names each one when drawn. */
export const VERB = {
  allow: "Allow", read: "Read", delete: "Delete", send: "Send", replace: "Replace", commit: "Commit", download: "Download", merge: "Merge", switch: "Switch", throwAway: "Throw away",
  publish: "Publish", open: "Open", close: "Close", start: "Start", run: "Run", install: "Install", remove: "Remove", write: "Write", move: "Move", copy: "Copy", change: "Change", edit: "Edit", stop: "Stop",
} as const;
export type Verb = (typeof VERB)[keyof typeof VERB];

/** Sent to the manager with a refused plan. */
export const KEEP_PLANNING = "The owner wants you to keep planning. Revise the plan and ask again.";

/** The command that starts a manager in a terminal. */
export const RUN_HINT = "claude-manager run";
