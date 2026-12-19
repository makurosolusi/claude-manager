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
import { PageHeader } from "@/components/page.header.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { ManagersList } from "../../server/managers.types.ts";
import { useApi } from "@/lib/api.client.ts";
import { parseHash } from "@/lib/hash.route.ts";
import { browserName, profilesOf, sessionsOf, stageMode, type BrowserSession, type OpenRequest } from "@/lib/browser.view.ts";
import { liveCallName } from "@/lib/browser.who.ts";
import { usePoll } from "@/lib/machine.ts";
import { call, whyOf } from "@/lib/managers.client.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { forgetDecoders } from "@/lib/use.browser.canvas.ts";
import { useBrowserFeed } from "@/lib/use.browser.feed.hooks.ts";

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
type Notice = { tone: "success" | "danger"; text: string } | null;
/** The New browser form: closed, open, or open as "Log in to <profile>". */
type NewForm = { loginTo: string | null } | null;
const enc = encodeURIComponent;
/** The `seen` list of GET /api/browser/sessions; [] from an older server or before the first answer. */
const seenOf = (body: unknown): SeenView[] => {
  const seen = (body as { seen?: unknown } | null | undefined)?.seen;
  return Array.isArray(seen) ? (seen as SeenView[]) : [];
};
type BrowserTab = "live" | "history";
const BROWSER_TABS: readonly TabItem<BrowserTab>[] = [{ id: "live", label: "Live" }, { id: "history", label: "History" }];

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

  const act = async (fn: () => Promise<string>) => {
    setBusy(true);
    try { setNotice({ tone: "success", text: await fn() }); } catch (e) { setNotice({ tone: "danger", text: whyOf(e) }); } finally { setBusy(false); reload(); }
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
    return s.login ? `Saved the login of profile ${s.profile}.` : "Closed the browser.";
  });
  // Ending an agent's session (or any from a tile) asks first: the agent loses the page it works in.
  const [askEnd, setAskEnd] = useState<BrowserSession | null>(null);
  const confirmEnd = () => { const s = askEnd; setAskEnd(null); if (s) end(s); };
  const remove = () => {
    const name = askDelete;
    setAskDelete(null);
    if (name) void act(async () => { await call("DELETE", `${PROFILES}/${enc(name)}`); return `Deleted profile ${name}.`; });
  };
  const profileList = profilesOf(profiles.data);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader title="Browser" icon={Globe} description={livePageSummary(sessions, seen.length, profileList.length)} actions={<Button size="sm" onClick={() => openNew(null)}><Plus aria-hidden />New browser</Button>} />
      <Tabs items={BROWSER_TABS} value={tab} onChange={setTab} label="Browser views" idBase="browser" />
      {tab === "history" && <div id="browser-panel-history" role="tabpanel" aria-labelledby="browser-tab-history"><BrowserHistory managers={managers} now={now} /></div>}
      {tab === "live" && <div id="browser-panel-live" role="tabpanel" aria-labelledby="browser-tab-live" className="flex flex-col gap-4">
      {notice && <NoticeBar tone={notice.tone} onClose={() => setNotice(null)}>{notice.text}</NoticeBar>}
      {error && !staged && error.id !== endedId && <NoticeBar tone="danger" onClose={clearError}>{error.error}</NoticeBar>}
      {fetched.error && pushed === null && <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load browser sessions. {fetched.error.message}</p>}
      {!(fetched.error && pushed === null) && <BrowserGrid sessions={sessions} seen={seen} loading={fetched.loading && pushed === null} feed={feed} connected={connected} stageId={stageId} onOpen={openStage} onNew={() => openNew(null)} now={now} onEnd={setAskEnd} managers={managers} />}
      {profiles.error && profiles.data === undefined
        ? <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load profiles. {profiles.error.message}</p>
        : <BrowserProfiles profiles={profileList} sessions={sessions} managers={managers} now={now} busy={busy} onLogin={openNew} onDelete={setAskDelete} />}
      {staged && <BrowserStage session={staged} feed={feed} connected={connected} now={now} error={error?.id === staged.id ? error : null} onClose={closeStage} onEnd={(s) => (stageMode(s) === "shared" ? setAskEnd(s) : end(s))} busy={busy} managers={managers} />}
      <ConfirmDialog open={askEnd !== null} title={askEnd ? `${endLabel(askEnd)}: ${browserName(askEnd, liveCallName(askEnd, managers))}?` : ""} body={askEnd?.startedBy === "owner" ? "The page closes. The profile keeps its logins." : "The agent loses the page it works in. The profile keeps its logins."} confirmLabel={askEnd ? endLabel(askEnd) : "End session"} destructive busy={busy} onConfirm={confirmEnd} onCancel={() => setAskEnd(null)} />
      <NewBrowserDialog open={newForm !== null && staged === null} profiles={profileList} loginTo={newForm?.loginTo ?? null} busy={busy} error={startError} onStart={(req) => void start(req)} onCancel={() => setNewForm(null)} />
      <ConfirmDialog open={askDelete !== null && staged === null} title={`Delete profile ${askDelete ?? ""}?`} body="Its saved logins are removed. Agents can no longer use it." confirmLabel="Delete" destructive busy={busy} onConfirm={remove} onCancel={() => setAskDelete(null)} />
      </div>}
    </div>
  );
}
