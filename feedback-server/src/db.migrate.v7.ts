import type { Database } from "bun:sqlite";

// Why v7: the peer relay (manager-to-manager chat across devices). Devices register an Ed25519 key, link to each other
// through invites, and leave end-to-end encrypted messages in a mailbox; the server stores only ciphertext and routing.
// Only adds tables, so the 0.5.0 binary keeps working on this database and simply ignores them; no existing table is touched.

const TABLES = `
  CREATE TABLE IF NOT EXISTS peer_device (
    id TEXT PRIMARY KEY,
    sign_pub TEXT NOT NULL,
    box_pub TEXT NOT NULL,
    name TEXT NOT NULL,
    -- Ed25519 signature by sign_pub over the box_pub binding text (see peers.auth.ts), returned to peers so a relay cannot swap box_pub.
    box_sig TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_seen INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS peer_link (
    a TEXT NOT NULL,
    b TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (a, b)
  );
  CREATE TABLE IF NOT EXISTS peer_invite (
    secret_hash TEXT NOT NULL,
    device TEXT NOT NULL,
    card TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    -- Per device, so one device can never overwrite another's invite.
    PRIMARY KEY (device, secret_hash)
  );
  CREATE TABLE IF NOT EXISTS peer_block (
    blocker TEXT NOT NULL,
    blocked TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (blocker, blocked)
  );
  CREATE TABLE IF NOT EXISTS peer_msg (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    sender TEXT NOT NULL,
    recipient TEXT NOT NULL,
    msg_id TEXT NOT NULL,
    v INTEGER NOT NULL,
    n TEXT NOT NULL,
    ct TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    UNIQUE (sender, msg_id)
  );
  CREATE INDEX IF NOT EXISTS peer_msg_recipient ON peer_msg(recipient, seq);
  CREATE INDEX IF NOT EXISTS peer_msg_sender ON peer_msg(sender);
  CREATE INDEX IF NOT EXISTS peer_msg_created ON peer_msg(created_at);
  CREATE INDEX IF NOT EXISTS peer_invite_device ON peer_invite(device);`;

/** Creates the peer relay tables and indexes (only what is missing); safe to run again. */
export function migrateToV7(db: Database): void {
  db.run(TABLES);
}
