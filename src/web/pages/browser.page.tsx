import { useCallback, useEffect, useState } from "react";
import { Globe } from "lucide-react";
import { BrowserProfiles } from "@/components/browser.profiles.tsx";
import { BrowserStage } from "@/components/browser.stage.tsx";
import { BrowserGrid } from "@/components/browser.tile.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { useApi } from "@/lib/api.client.ts";
import { parseHash } from "@/lib/hash.route.ts";
import { profilesOf, sessionsOf, type BrowserSession } from "@/lib/browser.view.ts";
import { call, whyOf } from "@/lib/managers.client.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { useBrowserFeed } from "@/lib/use.browser.feed.ts";

const SUBTITLE = "What your agents have open in their browsers. Click one to watch it, take over and hand it back.";
const PROFILES = "/api/browser/profiles";
/** Hash param naming the session whose stage opens (browser.attention.ts `browserLink`). */
const SESSION_PARAM = "session";
const linkedNow = () => (typeof location === "undefined" ? null : parseHash(location.hash).params.get(SESSION_PARAM));

/** The `session` param of the hash, kept current on hashchange; null where there is no location (server render). */
function useLinkedSession(): string | null {
  const [linked, setLinked] = useState(linkedNow);
  useEffect(() => {
    const onChange = () => setLinked(linkedNow());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return linked;
}
type Notice = { tone: "success" | "danger"; text: string } | null;
const enc = encodeURIComponent;

/** `#/browser`: a live tile per agent browser, one enlarged stage, and the named profiles. Updates are pushed over the hub; the lists are fetched once and again after a reconnect or a write. */
export function BrowserPage() {
  const now = useNow(SECOND_TICK_MS);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  const { feed, sessions: pushed, connected, error, clearError } = useBrowserFeed();
  useEffect(() => { if (connected) reload(); }, [connected, reload]);
  const fetched = useApi<unknown>("/api/browser/sessions", {}, tick);
  const profiles = useApi<unknown>(PROFILES, {}, tick);
  const sessions: BrowserSession[] = pushed ?? sessionsOf(fetched.data);
  const [stageId, setStageId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const [askDelete, setAskDelete] = useState<string | null>(null);
  const staged = sessions.find((s) => s.id === stageId) ?? null;
  // The session ended under an open stage: close it instead of showing a frozen picture.
  useEffect(() => { if (stageId && fetched.data !== undefined && !staged) setStageId(null); }, [stageId, staged, fetched.data]);
  const openStage = (id: string) => { clearError(); setStageId(id); };
  // `#/browser?session=<id>` (the owner's needs-you link) opens that session's stage once it is listed, once per link.
  const linked = useLinkedSession();
  const [opened, setOpened] = useState<string | null>(null);
  useEffect(() => {
    if (!linked || linked === opened || !sessions.some((s) => s.id === linked)) return;
    setOpened(linked);
    setStageId(linked);
  }, [linked, opened, sessions]);
  const closeStage = useCallback(() => setStageId(null), []);

  const act = async (fn: () => Promise<string>) => {
    setBusy(true);
    try { setNotice({ tone: "success", text: await fn() }); } catch (e) { setNotice({ tone: "danger", text: whyOf(e) }); } finally { setBusy(false); reload(); }
  };
  const login = (name: string) => void act(async () => { await call("POST", `${PROFILES}/${enc(name)}/login`); return `A login window for ${name} is open. Log in there, then close it.`; });
  const remove = () => {
    const name = askDelete;
    setAskDelete(null);
    if (name) void act(async () => { await call("DELETE", `${PROFILES}/${enc(name)}`); return `Deleted profile ${name}.`; });
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Browser" icon={Globe} description={SUBTITLE} />
      {notice && <NoticeBar tone={notice.tone} onClose={() => setNotice(null)}>{notice.text}</NoticeBar>}
      {error && !staged && <NoticeBar tone="danger" onClose={clearError}>{error.error}</NoticeBar>}
      {fetched.error && pushed === null && <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load browser sessions. {fetched.error.message}</p>}
      {!(fetched.error && pushed === null) && <BrowserGrid sessions={sessions} loading={fetched.loading && pushed === null} feed={feed} stageId={stageId} onOpen={openStage} />}
      {profiles.error && profiles.data === undefined
        ? <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load profiles. {profiles.error.message}</p>
        : <BrowserProfiles profiles={profilesOf(profiles.data)} sessions={sessions} now={now} busy={busy} onLogin={login} onDelete={setAskDelete} />}
      {staged && <BrowserStage session={staged} feed={feed} now={now} error={error?.id === staged.id ? error : null} onClose={closeStage} />}
      <ConfirmDialog open={askDelete !== null && staged === null} title={`Delete profile ${askDelete ?? ""}?`} body="Its saved logins are removed. Agents can no longer use it." confirmLabel="Delete" destructive busy={busy} onConfirm={remove} onCancel={() => setAskDelete(null)} />
    </div>
  );
}
