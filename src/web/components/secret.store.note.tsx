import type { SecretStoreStatus } from "../../secrets/secrets.backend.ts";

/** What the file store is, said plainly (the same words are in docs/troubleshooting.md). */
export const FILE_STORE_WARNING = "These files are not encrypted: any program running as your user can read them.";

/** Settings: where the bot token and other secrets are saved, and, when it is the fallback file store, why and the fix. */
export function SecretStoreNote({ store }: { store: SecretStoreStatus | undefined }) {
  if (!store) return null;
  if (!store.reason) return <p className="text-xs text-fg-subtle">Secrets are saved in {store.label}.</p>;
  return (
    <div role="status" className="flex flex-col gap-1 text-xs text-tone-warning-fg">
      <p>Secrets are saved in {store.label}: {store.reason}. {FILE_STORE_WARNING}</p>
      {store.fix && <p>To use the login keychain again, unlock it in Terminal, then restart claude-manager: <code className="select-all rounded bg-muted px-1 font-mono">{store.fix}</code></p>}
    </div>
  );
}
