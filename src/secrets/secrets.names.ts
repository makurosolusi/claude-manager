import { CliError } from "../cli.error.ts";
import { ADMIN_TOKEN_NAME, DEVICE_MAP_NAME, DEVICE_TOKEN_NAME, READER_TOKEN_NAME } from "../feedback/feedback.types.ts";
import { TELEGRAM_NODE_SECRET, TELEGRAM_TOKEN_SECRET } from "../telegram/telegram.types.ts";
import { SPEECH_KEY_OPENAI, SPEECH_KEY_OPENROUTER, SPEECH_KEY_RETIRED, TTS_TOKEN_SECRET } from "./secrets.speech.names.ts";

/** The service name every Keychain / libsecret item is stored under. */
export const SECRET_SERVICE = "claude-manager";
const NAME_RE = /^[a-z0-9][a-z0-9\-_.]{0,63}$/;
/** Written, read back and deleted by `doctor`; reserved, so the probe can never overwrite a real secret. */
export const DOCTOR_PROBE_SECRET = "claude-manager-doctor-probe";

/** The local code-signing keychain's password (install/sign.local.ts): whoever reads it can sign code that inherits the binary's macOS grants. */
export const SIGN_KEYCHAIN_SECRET = "claude-manager-signing-keychain";

/** His own Telegram account in the Messages card (src/chats/chats.vault.ts): the numbers of his registration, and the signed-in session. */
export const CHATS_APP_SECRET = "personal-chats-app";
export const CHATS_SESSION_SECRET = "personal-chats-session";

/** Secrets only the host reads, in-process: `secret exec` and `get` refuse them for everyone, agents and owner (H2). */
export const HOST_ONLY_SECRETS: readonly string[] = [CHATS_APP_SECRET, CHATS_SESSION_SECRET,TELEGRAM_TOKEN_SECRET, TELEGRAM_NODE_SECRET, DEVICE_TOKEN_NAME, ADMIN_TOKEN_NAME, DEVICE_MAP_NAME, READER_TOKEN_NAME, SIGN_KEYCHAIN_SECRET, TTS_TOKEN_SECRET, SPEECH_KEY_OPENAI, SPEECH_KEY_OPENROUTER, SPEECH_KEY_RETIRED];

/**
 * Modules and helpers that read or write vault values in-process. Runtime code an agent runs (`bun -e`, a heredoc, a script
 * file named on the command line) that names one is denied (policy.telegram.ts), so a host-only secret cannot be read by
 * importing the code that reads it. Add every new module or helper that returns a secret value here.
 */
export const SECRET_CODE_NAMES: readonly string[] = [
  "secrets.backend", "secrets.keychain", "secrets.store", "feedback.vault", "feedback.tokens", "telegram.token", "nodes.telegram", "sign.local", "voice.tts", "voice.host", "host.voice", "startVoiceFor", "telegram.listen", "hostTranscriber", "speech.api", "makeSpeechModule", "defaultSignIo",
  "pickBackend", "macStore", "headlessStore", "desktopStore", "readVaultValue", "readableVaultValues", "vaultValuesByName", "readInboxToken", "readDeviceMap", "storeSecret", "readSecret", "getSecret",
  // The private chat between people (docs/plans/people-chat.md): its modules open the chat, its keys or this device's identity keys.
  "people.crypto", "people.db", "people.store", "people.files", "people.out", "people.send", "people.receive", "people.host", "people.secret", "people.api", "peopleModule", "peers.identity", "ensureIdentity",
  // His own Telegram conversations (docs/plans/messages-card-t2609.md, step 3): its modules read the session or the messages.
  "chats.vault", "chats.link", "chats.api", "chatsModule",
];

/** A secret's handle: lower-case letters, digits, `-`, `_`, `.`; 1 to 64 characters, starting with a letter or digit. */
export function assertSecretName(name: string | undefined): string {
  if (!name || !NAME_RE.test(name)) throw new CliError(`Invalid secret name${name ? ` "${name}"` : ""}: use [a-z0-9][a-z0-9-_.]{0,63}.`, 2);
  if (name === DOCTOR_PROBE_SECRET) throw new CliError(`The secret name "${name}" is reserved for the doctor's store check; choose another name.`, 2);
  return name;
}
