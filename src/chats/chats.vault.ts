import { pickBackend, type Backend } from "../secrets/secrets.backend.ts";
import { CHATS_APP_SECRET, CHATS_SESSION_SECRET } from "../secrets/secrets.names.ts";
import { removeSecret, storeSecret } from "../secrets/secrets.store.ts";

// The only module that reads, saves or removes the two secrets of his own Telegram: the registration's numbers and the
// session. Both are full access to the account, so nothing here logs, and no error repeats a value.

/** A secret store that does not answer in this time (a Keychain prompt) counts as unreadable. */
export const VAULT_TIMEOUT_MS = 3_000;

export interface ChatsApp { id: number; hash: string }
export interface ChatsVault {
  read(): Promise<{ app: ChatsApp | null; session: string | null }>;
  saveApp(app: ChatsApp): Promise<void>;
  saveSession(session: string): Promise<void>;
  removeApp(): Promise<void>;
  removeSession(): Promise<void>;
}

const APP = /^([1-9]\d{0,9}):([0-9a-f]{32})$/;
/** Telegram's ids of a registration are signed 32-bit numbers. */
const APP_ID_MAX = 2 ** 31 - 1;

/** The registration, or null when these are not such numbers. */
export function appOf(id: unknown, hash: unknown): ChatsApp | null {
  if (typeof id !== "number" || !Number.isSafeInteger(id) || id > APP_ID_MAX || typeof hash !== "string") return null;
  const m = APP.exec(`${id}:${hash.toLowerCase()}`);
  return m && { id, hash: m[2]! };
}

async function readOne(backend: Backend, name: string): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("own chats: the secret store did not answer")), VAULT_TIMEOUT_MS); });
  try {
    return (await Promise.race([backend.read(name), late]))?.trim() || null;
  } finally {
    clearTimeout(timer);
  }
}

/** `backend`: for tests; default is this computer's own secret store. */
export function createVault(backend: () => Backend = pickBackend): ChatsVault {
  return {
    async read() {
      const store = backend();
      const [app, session] = await Promise.all([readOne(store, CHATS_APP_SECRET), readOne(store, CHATS_SESSION_SECRET)]);
      const m = APP.exec(app ?? "");
      return { app: m && { id: Number(m[1]), hash: m[2]! }, session };
    },
    saveApp: (app) => storeSecret(CHATS_APP_SECRET, `${app.id}:${app.hash}`, { note: "Own Telegram: registration", backend: backend() }),
    saveSession: (session) => storeSecret(CHATS_SESSION_SECRET, session, { note: "Own Telegram: session", backend: backend() }),
    removeApp: async () => void (await removeSecret(CHATS_APP_SECRET, backend())),
    removeSession: async () => void (await removeSecret(CHATS_SESSION_SECRET, backend())),
  };
}
