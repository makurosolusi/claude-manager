import { useState } from "react";
import { createApi, errorText } from "../lib/api.ts";
import { Button } from "../ui/button.tsx";
import { Input } from "../ui/input.tsx";

/** Checks a token against the server: resolves when it is the admin token, rejects with a message otherwise. */
export async function checkToken(token: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await createApi({ token: () => token, onUnauthorized: () => {}, fetchFn }).call("GET", "/v1/admin/intake");
}

/** The admin token form. The token is verified before it is kept (the caller stores it in sessionStorage). */
export function Login({ onToken, notice, check = checkToken }: { onToken: (token: string) => void; notice?: string; check?: (token: string) => Promise<void> }) {
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await check(token.trim());
      onToken(token.trim());
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="mx-auto mt-24 flex max-w-sm flex-col gap-3 p-4">
      <h1 className="text-lg font-semibold">Feedback console</h1>
      {notice && <p role="alert" className="text-sm text-destructive">{notice}</p>}
      <form className="flex flex-col gap-3" onSubmit={(e) => void submit(e)}>
        <label className="flex flex-col gap-1 text-sm">Admin token
          <Input type="password" autoComplete="off" required value={token} onChange={(e) => setToken(e.target.value)} />
        </label>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        <Button type="submit" disabled={busy || !token.trim()}>Sign in</Button>
      </form>
      <p className="text-xs text-muted-foreground">The token stays in this tab only and is forgotten when you close it.</p>
    </main>
  );
}
