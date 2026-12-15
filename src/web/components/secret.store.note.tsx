import type { SecretStoreStatus } from "../../secrets/secrets.backend.ts";

/** Settings: where the bot token and other secrets are saved, and, when it is the fallback file store, why and the fix. */
export function SecretStoreNote({ store }: { store: SecretStoreStatus | undefined }) {
  if (!store) return null;
  if (!store.reason) return <p className="text-xs text-fg-subtle">Secrets are saved in {store.label}.</p>;
  return (
    <div role="status" className="flex flex-col gap-1 text-xs text-tone-warning-fg">
      <p>Secrets are saved in {store.label}: {store.reason}. They stay private to your user account.</p>
      {store.fix && <p>To use the login keychain again, unlock it in Terminal, then restart claude-manager: <code className="select-all rounded bg-muted px-1 font-mono">{store.fix}</code></p>}
    </div>
  );
}
