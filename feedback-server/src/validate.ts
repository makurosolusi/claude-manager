import { createHash } from "node:crypto";

export const KINDS = ["bug", "idea", "question"] as const;
export const STATUSES = ["new", "claimed", "done", "spam", "trashed"] as const;
/** Statuses of the first version. PATCH and the list filter still accept them and map them like migration 4 did. */
export const LEGACY_STATUSES = { accepted: "claimed", duplicate: "done", rejected: "done" } as const;
export type Kind = (typeof KINDS)[number];
export type Status = (typeof STATUSES)[number];

export const MAX_TITLE = 120;
export const MAX_BODY = 8000;
export const MAX_NOTE = 2000;
export const MAX_PROJECT = 80;
const MAX_SHORT = 64;
const SENDER_RE = /^[A-Za-z0-9_-]{16,64}$/;
/** The project key is opaque to the server: letters, digits and . _ ~ - only. */
export const PROJECT_RE = /^[A-Za-z0-9._~-]{1,80}$/;

export interface NewFeedback {
  kind: Kind;
  title: string;
  body: string;
  cmVersion: string;
  os: string;
  fingerprint: string;
  clientId: string | null;
  project: string;
  projectName: string;
  machine: string;
  sender: string;
}

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

/** Hash of the normalized kind and title; used when the client sends no fingerprint. */
export function fingerprintOf(kind: string, title: string): string {
  return createHash("sha256").update(`${kind}\n${title.toLowerCase().replace(/\s+/g, " ").trim()}`).digest("hex");
}

/** Checks an optional string field of at most `max` characters; returns an error text or null. */
const badShort = (k: string, v: unknown, max: number) => (v !== undefined && (typeof v !== "string" || v.length > max) ? `${k} must be a string of at most ${max} characters` : null);

/** Validates a submit body; every field beyond kind and title is optional. */
export function parseNewFeedback(input: unknown): Result<NewFeedback> {
  if (!isObj(input)) return { ok: false, error: "body must be a JSON object" };
  const { kind, title, body, cmVersion, os, fingerprint, clientId, project, projectName, machine, sender } = input;
  if (typeof kind !== "string" || !(KINDS as readonly string[]).includes(kind)) return { ok: false, error: `kind must be one of ${KINDS.join(", ")}` };
  if (typeof title !== "string" || !title.trim() || title.length > MAX_TITLE) return { ok: false, error: `title must be 1-${MAX_TITLE} characters` };
  const short = [badShort("body", body, MAX_BODY), badShort("cmVersion", cmVersion, MAX_SHORT), badShort("os", os, MAX_SHORT), badShort("machine", machine, MAX_SHORT), badShort("projectName", projectName, MAX_PROJECT)].find(Boolean);
  if (short) return { ok: false, error: short };
  if (fingerprint !== undefined && (typeof fingerprint !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(fingerprint))) return { ok: false, error: "fingerprint must be 8-128 characters of A-Z a-z 0-9 _ -" };
  if (clientId !== undefined && (typeof clientId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(clientId))) return { ok: false, error: "clientId must be 1-64 characters of A-Z a-z 0-9 _ -" };
  if (project !== undefined && (typeof project !== "string" || !PROJECT_RE.test(project))) return { ok: false, error: `project must be 1-${MAX_PROJECT} characters of A-Z a-z 0-9 . _ ~ -` };
  if (sender !== undefined && (typeof sender !== "string" || !SENDER_RE.test(sender))) return { ok: false, error: "sender must be 16-64 characters of A-Z a-z 0-9 _ -" };
  return {
    ok: true,
    value: {
      clientId: (clientId as string | undefined) ?? null,
      kind: kind as Kind,
      title: title.trim(),
      body: (body as string | undefined) ?? "",
      cmVersion: (cmVersion as string | undefined) ?? "",
      os: (os as string | undefined) ?? "",
      fingerprint: (fingerprint as string | undefined) ?? fingerprintOf(kind, title),
      project: (project as string | undefined) ?? "",
      projectName: ((projectName as string | undefined) ?? "").trim(),
      machine: ((machine as string | undefined) ?? "").trim(),
      sender: (sender as string | undefined) ?? "",
    },
  };
}

/** A status name of either generation, mapped to the current set; `label` records what an old name meant. */
export function normalizeStatus(s: string): { status: Status; label: string | null } | null {
  if ((STATUSES as readonly string[]).includes(s)) return { status: s as Status, label: null };
  if (s in LEGACY_STATUSES) return { status: LEGACY_STATUSES[s as keyof typeof LEGACY_STATUSES], label: s === "accepted" ? null : s };
  return null;
}

/** Validates the admin PATCH body. */
export function parsePatch(input: unknown): Result<{ status: Status; label: string | null; note: string | null }> {
  if (!isObj(input)) return { ok: false, error: "body must be a JSON object" };
  const { status, note } = input;
  const norm = typeof status === "string" ? normalizeStatus(status) : null;
  if (!norm) return { ok: false, error: `status must be one of ${[...STATUSES, ...Object.keys(LEGACY_STATUSES)].join(", ")}` };
  if (note !== undefined && (typeof note !== "string" || note.length > MAX_NOTE)) return { ok: false, error: `note must be a string of at most ${MAX_NOTE} characters` };
  return { ok: true, value: { ...norm, note: (note as string | undefined) ?? null } };
}
