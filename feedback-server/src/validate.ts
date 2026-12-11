import { createHash } from "node:crypto";

export const KINDS = ["bug", "idea", "question"] as const;
export const STATUSES = ["new", "accepted", "duplicate", "done", "rejected"] as const;
export type Kind = (typeof KINDS)[number];
export type Status = (typeof STATUSES)[number];

export const MAX_TITLE = 120;
export const MAX_BODY = 8000;
export const MAX_NOTE = 2000;
const MAX_SHORT = 64;

export interface NewFeedback {
  kind: Kind;
  title: string;
  body: string;
  cmVersion: string;
  os: string;
  fingerprint: string;
  clientId: string | null;
}

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

/** Hash of the normalized kind and title; used when the client sends no fingerprint. */
export function fingerprintOf(kind: string, title: string): string {
  return createHash("sha256").update(`${kind}\n${title.toLowerCase().replace(/\s+/g, " ").trim()}`).digest("hex");
}

export function parseNewFeedback(input: unknown): Result<NewFeedback> {
  if (!isObj(input)) return { ok: false, error: "body must be a JSON object" };
  const { kind, title, body, cmVersion, os, fingerprint, clientId } = input;
  if (typeof kind !== "string" || !(KINDS as readonly string[]).includes(kind)) return { ok: false, error: `kind must be one of ${KINDS.join(", ")}` };
  if (typeof title !== "string" || !title.trim() || title.length > MAX_TITLE) return { ok: false, error: `title must be 1-${MAX_TITLE} characters` };
  if (body !== undefined && (typeof body !== "string" || body.length > MAX_BODY)) return { ok: false, error: `body must be a string of at most ${MAX_BODY} characters` };
  for (const [k, v] of [["cmVersion", cmVersion], ["os", os]] as const) {
    if (v !== undefined && (typeof v !== "string" || v.length > MAX_SHORT)) return { ok: false, error: `${k} must be a string of at most ${MAX_SHORT} characters` };
  }
  if (fingerprint !== undefined && (typeof fingerprint !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(fingerprint))) return { ok: false, error: "fingerprint must be 8-128 characters of A-Z a-z 0-9 _ -" };
  if (clientId !== undefined && (typeof clientId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(clientId))) return { ok: false, error: "clientId must be 1-64 characters of A-Z a-z 0-9 _ -" };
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
    },
  };
}

export function parsePatch(input: unknown): Result<{ status: Status; note: string | null }> {
  if (!isObj(input)) return { ok: false, error: "body must be a JSON object" };
  const { status, note } = input;
  if (typeof status !== "string" || !(STATUSES as readonly string[]).includes(status)) return { ok: false, error: `status must be one of ${STATUSES.join(", ")}` };
  if (note !== undefined && (typeof note !== "string" || note.length > MAX_NOTE)) return { ok: false, error: `note must be a string of at most ${MAX_NOTE} characters` };
  return { ok: true, value: { status: status as Status, note: (note as string | undefined) ?? null } };
}
