import type { SecretStoreStatus } from "../../secrets/secrets.backend.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    warning: "These files are not encrypted: any program running as your user can read them.",
    saved: (where: string) => `Secrets are saved in ${where}.`,
    fallback: (where: string, why: string) => `Secrets are saved in ${where}: ${why}.`,
    unlock: "To use the login keychain again, unlock it in Terminal, then restart claude-manager:",
    where: (_store: SecretStoreStatus["store"], label: string) => label,
    why: (reason: string) => reason,
  },
  {
    warning: "File ini tidak dienkripsi: program apa pun yang berjalan sebagai user Anda bisa membacanya.",
    saved: (where) => `Secret disimpan di ${where}.`,
    fallback: (where, why) => `Secret disimpan di ${where}: ${why}.`,
    unlock: "Untuk memakai keychain login lagi, buka kuncinya di Terminal, lalu restart claude-manager:",
    where: (store) => ({ keychain: "keychain login", keyring: "keyring sistem (secret-tool)", file: "file di ~/.claude-manager/secrets (mode 600)" })[store],
    // The host words its reason in English (src/secrets/secrets.keychain.ts); an unknown one gets the plain general sentence.
    why: (reason) => {
      if (reason.includes("no screen session")) return "keychain login terkunci, dan proses ini tidak punya sesi layar untuk meminta password (ssh atau service di latar)";
      if (reason.includes("was not found")) return "keychain login tidak ditemukan";
      if (reason.includes("could not be checked")) return "keychain login tidak bisa diperiksa (tool security tidak berjalan)";
      if (reason.includes("did not answer")) return "keychain login tidak menjawab (mungkin terkunci dan menunggu password)";
      if (reason.includes("refused to write")) return "macOS menolak menulis ke keychain login dari sesi ini (error izin tulis)";
      if (reason.includes("is locked")) return "keychain login terkunci";
      return "keychain login tidak bisa dibuka";
    },
  },
);

/** What the file store is, said plainly (the same words are in docs/troubleshooting.md). */
export const FILE_STORE_WARNING = SAY("en").warning;

/** Settings: where the bot token and other secrets are saved, and, when it is the fallback file store, why and the fix. */
export function SecretStoreNote({ store }: { store: SecretStoreStatus | undefined }) {
  if (!store) return null;
  const t = SAY();
  const where = t.where(store.store, store.label);
  if (!store.reason) return <p className="text-xs text-fg-subtle">{t.saved(where)}</p>;
  return (
    <div role="status" className="flex flex-col gap-1 text-xs text-tone-warning-fg">
      <p>{t.fallback(where, t.why(store.reason))} {t.warning}</p>
      {store.fix && <p>{t.unlock} <code className="select-all rounded bg-muted px-1 font-mono">{store.fix}</code></p>}
    </div>
  );
}
