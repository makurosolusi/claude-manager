import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { assertTestWriteSafe } from "../app.paths.ts";
import { readRole } from "../nodes/nodes.role.ts";
import { feedbackDir } from "./feedback.types.ts";

// Who a report comes from, as the server takes it: a random install id (never a name) and a machine label.

const SENDER_BYTES = 16;
/** The server takes a sender of 16 to 64 characters and a machine of at most 64. */
const SENDER_RE = /^[A-Za-z0-9]{16,64}$/;
export const MACHINE_MAX = 64;

const senderPath = () => join(feedbackDir(), "sender.id");

/** This install's random id, made on first use and kept (owner-only file). It carries no personal data; the server stores only a hash. */
export function senderId(): string {
  const path = senderPath();
  if (existsSync(path)) {
    const id = readFileSync(path, "utf8").trim();
    if (SENDER_RE.test(id)) return id;
  }
  assertTestWriteSafe(path);
  mkdirSync(feedbackDir(), { recursive: true, mode: 0o700 });
  const id = randomBytes(SENDER_BYTES).toString("hex");
  writeFileSync(path, `${id}\n`, { mode: 0o600 });
  chmodSync(path, 0o600);
  return id;
}

/** The machine label: the node name on a node, else the host name. */
export const machineName = (): string => (readRole()?.nodeName ?? hostname()).slice(0, MACHINE_MAX);
