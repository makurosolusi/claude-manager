import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CleanView } from "./components/CleanView.tsx";
import { DataView } from "./components/DataView.tsx";
import { IntakeBanner } from "./components/IntakeBanner.tsx";
import { IntakeView } from "./components/IntakeView.tsx";
import { ItemDetail } from "./components/ItemDetail.tsx";
import { ItemsPanel } from "./components/ItemsPanel.tsx";
import { Login } from "./components/Login.tsx";
import { RulesView } from "./components/RulesView.tsx";
import { StatsView } from "./components/StatsView.tsx";
import { ToastProvider } from "./components/Toasts.tsx";
import { TokensView } from "./components/TokensView.tsx";
import { ApiContext, createApi, useApi } from "./lib/api.ts";
import { clearToken, loadToken, saveToken } from "./lib/session.ts";
import type { Intake } from "./lib/types.ts";
import { Button } from "./ui/button.tsx";

export const VIEWS = [
  { id: "items", label: "Items" },
  { id: "trash", label: "Trash" },
  { id: "clean", label: "Clean up" },
  { id: "rules", label: "Rules" },
  { id: "stats", label: "Stats" },
  { id: "data", label: "Import / export" },
  { id: "intake", label: "Intake" },
  { id: "tokens", label: "Tokens" },
] as const;
type ViewId = (typeof VIEWS)[number]["id"];

/** The signed-in console: banner, navigation and the current view. `detail` is an open item (it sits over the Items or Trash view). */
export function Shell({ onSignOut }: { onSignOut: () => void }) {
  const api = useApi();
  const [view, setView] = useState<ViewId>("items");
  const [detail, setDetail] = useState<number | null>(null);
  const [intake, setIntake] = useState<Intake | null>(null);
  const loadIntake = useCallback(() => { api.call<Intake>("GET", "/v1/admin/intake").then(setIntake).catch(() => setIntake(null)); }, [api]);
  useEffect(loadIntake, [loadIntake]);
  const go = (v: ViewId) => { setView(v); setDetail(null); };

  return (
    <div className="min-h-screen">
      <IntakeBanner intake={intake} onOpen={() => go("intake")} />
      <header className="flex flex-wrap items-center gap-1 border-b px-4 py-2">
        <strong className="mr-3">Feedback console</strong>
        {VIEWS.map((v) => <Button key={v.id} size="sm" variant={view === v.id && detail === null ? "secondary" : "ghost"} onClick={() => go(v.id)}>{v.label}</Button>)}
        <Button size="sm" variant="ghost" className="ml-auto" onClick={onSignOut}>Sign out</Button>
      </header>
      <main className="mx-auto max-w-6xl p-4">
        {detail !== null ? <ItemDetail id={detail} onBack={() => setDetail(null)} /> : (
          <>
            {view === "items" && <ItemsPanel mode="list" onOpen={setDetail} />}
            {view === "trash" && <ItemsPanel mode="trash" onOpen={setDetail} />}
            {view === "clean" && <CleanView />}
            {view === "rules" && <RulesView />}
            {view === "stats" && <StatsView />}
            {view === "data" && <DataView />}
            {view === "intake" && <IntakeView onChanged={loadIntake} />}
            {view === "tokens" && <TokensView />}
          </>
        )}
      </main>
    </div>
  );
}

/** The console: a login form until there is a token; a 401 anywhere clears the token and returns here. */
export function App() {
  const [token, setToken] = useState<string | null>(() => loadToken());
  const [notice, setNotice] = useState<string | undefined>();
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const signOut = useCallback((why?: string) => { clearToken(); setToken(null); setNotice(why); }, []);
  const api = useMemo(() => createApi({ token: () => tokenRef.current, onUnauthorized: () => signOut("The server did not accept the token. Sign in again.") }), [signOut]);

  if (!token) return <Login notice={notice} onToken={(t) => { saveToken(t); setNotice(undefined); setToken(t); }} />;
  return (
    <ApiContext.Provider value={api}>
      <ToastProvider><Shell onSignOut={() => signOut()} /></ToastProvider>
    </ApiContext.Provider>
  );
}
