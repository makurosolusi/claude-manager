/** Peer relay (encrypted mailbox for manager-to-manager chat) limits. The relay stores only ciphertext and routing. */
export interface RelayLimits {
  /** Longest long-poll wait in seconds; stays under typical proxy timeouts (60 s). */
  waitMaxS: number;
  /** Request time may differ from the server clock by this many ms; also how long a signature is remembered against replay. */
  skewMs: number;
  /** Messages one device may send per hour. */
  sendPerHour: number;
  /** Registrations per address and hour. */
  registerPerIpPerHour: number;
  /** Failed invite accepts per address and hour. */
  acceptFailPerIpPerHour: number;
  /** Queued, unacknowledged messages per recipient. */
  queueMax: number;
  /** Relay-wide: queued messages and their bytes (nonce + ciphertext) across all devices. Keeps the relay from filling the disk feedback intake shares. */
  totalMessagesMax: number;
  totalBytesMax: number;
  /** Messages one sender may keep queued for one recipient. */
  perSenderQueueMax: number;
  /** One sender's queued messages and bytes across all recipients, and messages sent per UTC day. */
  senderQueuedMax: number;
  senderBytesMax: number;
  senderPerDayMax: number;
  /** A device that never linked to anyone is removed after being idle this long. */
  deviceIdleMs: number;
  /** Registered devices, all together. */
  devicesMax: number;
  /** Parked long-polls per device and in total. */
  waitsPerDeviceMax: number;
  waitsGlobalMax: number;
  /** Blocks per device, and the page size of the block list. */
  blocksMax: number;
  blocksPage: number;
  /** Remembered signatures per device and in total; when full, new requests are refused rather than evicting (which would allow a replay). */
  replayPerDeviceMax: number;
  replayGlobalMax: number;
  /** Messages in one send call. */
  sendBatchMax: number;
  /** One message (nonce + ciphertext, base64 characters). */
  messageMaxBytes: number;
  /** Messages returned by one inbox call. */
  inboxBatchMax: number;
  /** Unacknowledged messages and invites older than this are deleted. */
  messageTtlMs: number;
  inviteTtlMs: number;
  /** Open invites per device. */
  invitesMax: number;
}

export const RELAY_LIMITS: RelayLimits = {
  waitMaxS: 25,
  skewMs: 300_000,
  sendPerHour: 300,
  registerPerIpPerHour: 20,
  acceptFailPerIpPerHour: 10,
  queueMax: 2000,
  totalMessagesMax: 20_000,
  totalBytesMax: 128 * 1024 * 1024,
  perSenderQueueMax: 200,
  senderQueuedMax: 1000,
  senderBytesMax: 16 * 1024 * 1024,
  senderPerDayMax: 2000,
  deviceIdleMs: 7 * 86_400_000,
  devicesMax: 10_000,
  waitsPerDeviceMax: 2,
  waitsGlobalMax: 200,
  blocksMax: 200,
  blocksPage: 100,
  replayPerDeviceMax: 600,
  replayGlobalMax: 100_000,
  sendBatchMax: 20,
  messageMaxBytes: 64 * 1024,
  inboxBatchMax: 100,
  messageTtlMs: 14 * 86_400_000,
  inviteTtlMs: 24 * 3_600_000,
  invitesMax: 10,
};

/** A device is stamped as seen at most this often, so polling does not write on every request. */
export const PEER_SEEN_GRANULARITY_MS = 30_000;
/** Largest invite card (the inviter's encrypted card) in characters. */
export const INVITE_CARD_MAX = 4096;
