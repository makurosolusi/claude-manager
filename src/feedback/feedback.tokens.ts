import { CliError } from "../cli.error.ts";
import { removeSecret, storeSecret } from "../secrets/secrets.store.ts";
import { ADMIN_TOKEN_NAME, READER_TOKEN_NAME } from "./feedback.types.ts";
import { readVaultValue } from "./feedback.vault.ts";

// Storing and reading the one optional feedback setting: the reader token. No function here logs a token or puts one in an error message.

/** A pasted token: the server's minimum (16) up to a sane cap, no spaces, commas or colons. */
const TOKEN_RE = /^[A-Za-z0-9._~+/=-]{16,512}$/;

/** Only the reader token is set by hand; the type stays a union so callers say which kind they mean. */
export type TokenWhich = "reader";

/** True when `t` has the shape the server accepts; says nothing about whether the server knows it. */
export const isTokenShape = (t: string): boolean => TOKEN_RE.test(t);

/** The token that opens the inbox: the reader token, else the admin token (the server accepts it as a reader), else none. */
export async function readInboxToken(): Promise<{ token: string; via: "reader" | "admin" } | null> {
  const reader = await readVaultValue(READER_TOKEN_NAME);
  if (reader) return { token: reader, via: "reader" };
  const admin = await readVaultValue(ADMIN_TOKEN_NAME);
  return admin ? { token: admin, via: "admin" } : null;
}

/** Stores a pasted reader token after a shape check; the error never echoes the value. */
export async function saveToken(which: TokenWhich, token: string): Promise<void> {
  const t = token.trim();
  if (!isTokenShape(t)) throw new CliError(`the ${which} token must be 16 to 512 characters of A-Z a-z 0-9 . _ ~ + / = -`);
  await storeSecret(READER_TOKEN_NAME, t, { note: "feedback reader token" });
}

/** Removes the stored reader token; false when none was set. */
export const clearToken = (_which: TokenWhich): Promise<boolean> => removeSecret(READER_TOKEN_NAME);
