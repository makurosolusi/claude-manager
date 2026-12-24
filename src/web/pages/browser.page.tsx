import { useCallback, useEffect, useState } from "react";
import { Globe, Plus } from "lucide-react";
import { NewBrowserDialog } from "@/components/browser.new.tsx";
import { BrowserHistory } from "@/components/browser.history.tsx";
import { Tabs, type TabItem } from "@/components/ui/tabs.tsx";
import { BrowserProfiles } from "@/components/browser.profiles.tsx";
import { BrowserStage } from "@/components/browser.stage.tsx";
import { BrowserGrid, endLabel, livePageSummary } from "@/components/browser.tile.tsx";
import type { SeenView } from "../../server/browser.seen.hub.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Toast } from "@/components/toaster.tsx";
import { ShowMore, useShowMore } from "@/components/show.more.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { ManagersList } from "../../server/managers.types.ts";
import { useApi } from "@/lib/api.client.ts";
import { parseHash } from "@/lib/hash.route.ts";
import { isDetectedId } from "@/components/browser.seen.tile.tsx";
import { browserName, profilesOf, sessionsOf, stageMode, type BrowserError, type BrowserSession, type OpenRequest } from "@/lib/browser.view.ts";
import { liveCallName } from "@/lib/browser.who.ts";
import { usePoll } from "@/lib/machine.ts";
import { call, whyOf } from "@/lib/managers.client.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { forgetDecoders } from "@/lib/use.browser.canvas.ts";
import { useBrowserFeed } from "@/lib/use.browser.feed.hooks.ts";
import { words } from "../../lang/lang.ts";

const SESSIONS = "/api/browser/sessions";
const PROFILES = "/api/browser/profiles";
/** Who drives each session: call names, animals and projects for the cards, the History rows and its filters. */
const MANAGERS = "/api/managers";
const NO_MANAGERS: ManagersList["managers"] = [];
/** How often the managers list is re-read while the tab is visible. */
const MANAGERS_POLL_MS = 30_000;
/** Hash param naming the session whose stage opens (browser.attention.ts `browserLink`). */
const SESSION_PARAM = "session";
const POP_PARAM = "pop";
/** A refusal gets the page banner, unless the open stage, a session just ended or a detected browser's card covers it. */
export function showsBanner(error: BrowserError | null, staged: boolean, endedId: string | null): error is BrowserError {
  return !!error && !staged && error.id !== endedId && !isDetectedId(error.id ?? "");
}

const linkedNow =() => (typeof location === "undefined" ? null : parseHash(location.hash).params.get(SESSION_PARAM));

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
type Notice = { tone: "success" | "danger"; text: string; retry?: () => void } | null;
/** The New browser form: closed, open, or open as "Log in to <profile>". */
type NewForm = { loginTo: string | null } | null;
const enc = encodeURIComponent;
/** The `seen` list of GET /api/browser/sessions; [] from an older server or before the first answer. */
const seenOf = (body: unknown): SeenView[] => {
  const seen = (body as { seen?: unknown } | null | undefined)?.seen;
  return Array.isArray(seen) ? (seen as SeenView[]) : [];
};
type BrowserTab = "live" | "history";
const SAY = words(
  {
    live: "Live", history: "History", loadFailed: (what: string, why: string) => `Couldn't load ${what}. ${why}`, retry: "Retry",
    sessions: "browser sessions", profiles: "profiles", loadingProfiles: "Loading profiles",
    savedLogin: (profile: string) => `Saved the login of profile ${profile}.`, closed: "Closed the browser.", deleted: (name: string) => `Deleted profile ${name}.`,
    title: "Browser", newBrowser: "New browser", views: "Browser views",
    ownBody: "The page closes. The profile keeps its logins.", agentBody: "The agent loses the page it works in. The profile keeps its logins.",
    endSession: "End session", askDelete: (name: string) => `Delete profile ${name}?`, deleteBody: "Its saved logins are removed. Agents can no longer use it.", delete: "Delete",
  },
  {
    live: "Langsung", history: "Riwayat", loadFailed: (what, why) => `Tidak bisa memuat ${what}. ${why}`, retry: "Coba lagi",
    sessions: "sesi browser", profiles: "profil", loadingProfiles: "Memuat profil",
    savedLogin: (profile) => `Login profil ${profile} sudah disimpan.`, closed: "Browser sudah ditutup.", deleted: (name) => `Profil ${name} sudah dihapus.`,
    title: "Browser", newBrowser: "Browser baru", views: "Tampilan browser",
    ownBody: "Halaman ditutup. Profil tetap menyimpan loginnya.", agentBody: "Agent kehilangan halaman tempatnya bekerja. Profil tetap menyimpan loginnya.",
    endSession: "Akhiri sesi", askDelete: (name) => `Hapus profil ${name}?`, deleteBody: "Login yang tersimpan ikut dihapus. Agent tidak bisa memakainya lagi.", delete: "Hapus",
  },
);
const BROWSER_TABS: readonly TabItem<BrowserTab>[] = [{ id: "live", get label() { return SAY().live; } }, { id: "history", get label() { return SAY().history; } }];

/** A load failure with its reason and a Retry. */
function LoadError({ what, message, onRetry }: { what: string; message: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-tone-danger-fg">
      <span className="min-w-0 break-words">{SAY().loadFailed(what, message)}</span>
      <Button size="sm" variant="outline" className="max-sm:min-h-11" onClick={onRetry}>{SAY().retry}</Button>
    </div>
  );
}

/** `#/browser`: a live tile per browser, one enlarged stage, New browser, and the named profiles. Updates are pushed over the hub; the lists are fetched once and again after a reconnect or a write. */
export function BrowserPage() {
  const now = useNow(SECOND_TICK_MS);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  const { feed, sessions: pushed, connected, error, clearError } = useBrowserFeed();
  useEffect(() => { if (connected) reload(); }, [connected, reload]);
  const fetched = useApi<unknown>(SESSIONS, {}, tick);
  const profiles = useApi<unknown>(PROFILES, {}, tick);
  // Re-read on an interval too: a host that comes up later adds the call names the cards would otherwise lack.
  const [managersTick] = usePoll(MANAGERS_POLL_MS);
  const managers = useApi<ManagersList>(MANAGERS, {}, tick + managersTick).data?.managers ?? NO_MANAGERS;
  const sessions: BrowserSession[] = pushed ?? sessionsOf(fetched.data);
  // Browsers started outside claude-manager: fetched with the list, then pushed with each bevent.
  const [pushedSeen, setPushedSeen] = useState<SeenView[] | null>(null);
  useEffect(() => (feed ? feed.on("seen", (p) => setPushedSeen(p.seen)) : undefined), [feed]);
  const seen: SeenView[] = pushedSeen ?? seenOf(fetched.data);
  const known = pushed !== null || fetched.data !== undefined;
  useEffect(() => { if (known) forgetDecoders([...sessions, ...seen].map((s) => s.id)); }, [known, sessions, seen]);
  // Leaving the page frees every kept picture.
  useEffect(() => () => forgetDecoders([]), []);
  const [tab, setTab] = useState<BrowserTab>("live");
  const [stageId, setStageId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const [askDelete, setAskDelete] = useState<string | null>(null);
  const [newForm, setNewForm] = useState<NewForm>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const staged = sessions.find((s) => s.id === stageId) ?? null;
  // The session ended under an open stage: close it instead of showing a frozen picture.
  useEffect(() => { if (stageId && fetched.data !== undefined && !staged) setStageId(null); }, [stageId, staged, fetched.data]);
  const openStage = (id: string) => { clearError(); setStageId(id); };
  // `#/browser?session=<id>` (the owner's needs-you link) and a just-started browser open their stage once listed, once each.
  const linked = useLinkedSession();
  const [want, setWant] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  useEffect(() => { if (linked) setWant(linked); }, [linked]);
  useEffect(() => {
    if (!want || want === opened || !sessions.some((s) => s.id === want)) return;
    setOpened(want);
    setStageId(want);
  }, [want, opened, sessions]);
  // A window popped out of the Workspace panel (`pop=1`) has nothing behind the view: Close closes the window.
  const closeStage = useCallback(() => { if (typeof location !== "undefined" && parseHash(location.hash).params.get(POP_PARAM) === "1") window.close(); else setStageId(null); }, []);

  const closeNotice = useCallback(() => setNotice(null), []);
  // A failure says why and offers Retry, which runs the same action again.
  const act = async (fn: () => Promise<string>) => {
    setBusy(true);
    try { setNotice({ tone: "success", text: await fn() }); } catch (e) { setNotice({ tone: "danger", text: whyOf(e), retry: () => void act(fn) }); } finally { setBusy(false); reload(); }
  };
  const openNew = (loginTo: string | null) => { setStartError(null); setNewForm({ loginTo }); };
  const start = async (req: OpenRequest) => {
    setBusy(true);
    setStartError(null);
    try {
      const { session } = await call<{ session: BrowserSession }>("POST", SESSIONS, req);
      setNewForm(null);
      setWant(session.id);
    } catch (e) {
      setStartError(whyOf(e));
    } finally {
      setBusy(false);
      reload();
    }
  };
  // The stream of a session we just ended answers once with "no browser session": that is not worth a banner.
  const [endedId, setEndedId] = useState<string | null>(null);
  const end = (s: BrowserSession) => void act(async () => {
    setEndedId(s.id);
    await call("DELETE", `${SESSIONS}/${enc(s.id)}`);
    setStageId(null);
    return s.login ? SAY().savedLogin(s.profile) : SAY().closed;
  });
  // Ending an agent's session (or any from a tile) asks first: the agent loses the page it works in.
  const [askEnd, setAskEnd] = useState<BrowserSession | null>(null);
  const confirmEnd = () => { const s = askEnd; setAskEnd(null); if (s) end(s); };
  const remove = () => {
    const name = askDelete;
    setAskDelete(null);
    if (name) void act(async () => { await call("DELETE", `${PROFILES}/${enc(name)}`); return SAY().deleted(name); });
  };
  const profileList = profilesOf(profiles.data);
  // Long lists show 20 tiles, then "Show more"; our sessions come before the ones started outside.
  const { left, more } = useShowMore<unknown>([...sessions, ...seen]);
  const shownCount = sessions.length + seen.length - left;
  const shownSessions = sessions.slice(0, shownCount);
  const shownSeen = seen.slice(0, Math.max(0, shownCount - sessions.length));

  const t = SAY();

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title={t.title} icon={Globe} description={livePageSummary(sessions, seen.length, profileList.length)} actions={<Button size="sm" onClick={() => openNew(null)}><Plus aria-hidden />{t.newBrowser}</Button>} />
      <Tabs items={BROWSER_TABS} value={tab} onChange={setTab} label={t.views} idBase="browser" />
      {tab === "history" && <div id="browser-panel-history" role="tabpanel" aria-labelledby="browser-tab-history"><BrowserHistory managers={managers} now={now} /></div>}
      {tab === "live" && <div id="browser-panel-live" role="tabpanel" aria-labelledby="browser-tab-live" className="flex flex-col gap-4">
      {notice && <Toast tone={notice.tone} onClose={closeNotice} action={notice.retry ? { label: t.retry, onClick: notice.retry } : undefined}>{notice.text}</Toast>}
      {showsBanner(error, staged !== null, endedId) && <NoticeBar tone="danger" onClose={clearError}>{error.error}</NoticeBar>}
      {fetched.error && pushed === null && <LoadError what={t.sessions}message={fetched.error.message} onRetry={reload} />}
      {!(fetched.error && pushed === null) && <BrowserGrid sessions={shownSessions} seen={shownSeen} loading={fetched.loading && pushed === null} feed={feed} connected={connected} stageId={stageId} onOpen={openStage} onNew={() => openNew(null)} now={now} onEnd={setAskEnd} managers={managers} />}
      <ShowMore left={left} onMore={more} />
      {profiles.error && profiles.data === undefined
        ? <LoadError what={t.profiles} message={profiles.error.message} onRetry={reload} />
        : profiles.loading ? <Skeleton label={t.loadingProfiles}rows={3} className="rounded-lg border" />
        : <BrowserProfiles profiles={profileList} sessions={sessions} managers={managers} now={now} busy={busy} onLogin={openNew} onDelete={setAskDelete} />}
      {staged && <BrowserStage session={staged} feed={feed} connected={connected} now={now} error={error?.id === staged.id ? error : null} onClose={closeStage} onEnd={(s) => (stageMode(s) === "shared" ? setAskEnd(s) : end(s))} busy={busy} managers={managers} />}
      <ConfirmDialog open={askEnd !== null} title={askEnd ? `${endLabel(askEnd)}: ${browserName(askEnd, liveCallName(askEnd, managers))}?` : ""} body={askEnd?.startedBy === "owner" ? t.ownBody : t.agentBody} confirmLabel={askEnd ? endLabel(askEnd) : t.endSession} destructive busy={busy} onConfirm={confirmEnd} onCancel={() => setAskEnd(null)} />
      <NewBrowserDialog open={newForm !== null && staged === null} profiles={profileList} loginTo={newForm?.loginTo ?? null} busy={busy} error={startError} onStart={(req) => void start(req)} onCancel={() => setNewForm(null)} />
      <ConfirmDialog open={askDelete !== null && staged === null} title={t.askDelete(askDelete ?? "")} body={t.deleteBody} confirmLabel={t.delete} destructive busy={busy} onConfirm={remove} onCancel={() => setAskDelete(null)} />
      </div>}
    </div>
  );
}
