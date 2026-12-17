// Shared constants and wire types of manager-to-manager chat ("peers"): device identity, E2E envelope, addresses.

/** Folder under the app dir holding identity.json and peers.db. */
export const PEERS_DIR = "peers";
export const IDENTITY_FILE = "identity.json";
export const IDENTITY_VERSION = 1;
/** Envelope format version; `open` refuses any other so a future format never decrypts wrongly. */
export const ENVELOPE_VERSION = 1;
/** HKDF salt of the message key (bumped together with ENVELOPE_VERSION). */
export const KDF_SALT = "cm-peer-v1";
export const NONCE_BYTES = 12;
/** Device id: first ID_BYTES bytes of sha256(signing public key), Crockford base32 = 16 characters. */
export const ID_BYTES = 10;
export const DEVICE_NAME_MAX = 40;
/** Characters of the device id shown after `#` to tell two same-named devices apart. */
export const TAG_LEN = 4;

/** What `identity.json` holds on disk. Keys are base64: public raw (32 bytes), private pkcs8. */
export interface IdentityFile {
  v: number;
  deviceId: string;
  name: string;
  createdAt: string;
  sign: { pub: string; priv: string };
  box: { pub: string; priv: string };
  /** Project names the owner hides from linked devices (default none: every project is visible). */
  hiddenProjects: string[];
}

/** The loaded identity: the public card plus the private keys as non-extractable-in-use CryptoKeys. */
export interface Identity {
  deviceId: string;
  name: string;
  signPub: string;
  boxPub: string;
  hiddenProjects: string[];
  signKey: CryptoKey;
  boxKey: CryptoKey;
}

/** One encrypted message as the relay sees it: routing in clear, the rest ciphertext. All binary fields are base64. */
export interface Envelope {
  v: number;
  /** Message id: unique per sender, bound into the AAD, the replay key. */
  id: string;
  from: string;
  to: string;
  /** AES-GCM nonce, random per message. */
  n: string;
  /** Ciphertext with the GCM tag. */
  ct: string;
}

/** A manager address parsed from "device:project[-N][#TAG]". */
export interface Address {
  device: string;
  project: string;
  /** Leading characters of a device id, from "#TAG". */
  tag?: string;
}

/** A manager a peer's card lists: where it lives and what it is called. */
export interface Candidate {
  deviceId: string;
  deviceName: string;
  label: string;
}

export type Resolved = { ok: true; match: Candidate } | { ok: false; reason: "none" | "ambiguous"; candidates: Candidate[] };

export type Trust = "mine" | "contact";
