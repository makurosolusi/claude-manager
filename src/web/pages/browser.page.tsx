import { useCallback, useEffect, useState } from "react";
import { Globe } from "lucide-react";
import { BrowserAdviceList } from "@/components/browser.advice.tsx";
import { BrowserVerdictLine, LoadError } from "@/components/browser.head.tsx";
import { BrowserHistory } from "@/components/browser.history.tsx";
import { LoginDialog } from "@/components/browser.new.tsx";
import { BrowserProfiles } from "@/components/browser.profiles.tsx";
import { RecentCards } from "@/components/browser.recent.cards.tsx";
import { isDetectedId } from "@/components/browser.seen.tile.tsx";
import { BrowserStage } from "@/components/browser.stage.tsx";
import { START_FIELD_ID, StartBar } from "@/components/browser.start.tsx";
import { BrowserGrid, endLabel } from "@/components/browser.tile.tsx";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { PageHeader } from "@/components/page.header.tsx";
import { ShowMore, useShowMore } from "@/components/show.more.tsx";
import { Toast } from "@/components/toaster.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import { Tabs, type TabItem } from "@/components/ui/tabs.tsx";
import type { SeenView } from "../../server/browser.seen.hub.ts";
import { dismiss, readDismissed } from "@/lib/advice.dismiss.ts";
import { useWriteStatus } from "@/lib/agent.write.ts";
import { GOOGLE_HOME } from "@/lib/browser.address.ts";
import { browserAdvice, browserVerdict, idleOwn, profileChoices, recentCards, startPlaces } from "@/lib/browser.judge.ts";
import { PROFILES, SESSIONS, trashProfiles, useBrowserData, type Outcome } from "@/lib/browser.page.data.ts";
import { readRecentUrls } from "@/lib/browser.recent.ts";
import { useDropSign } from "@/lib/line.sign.ts";
import { staleLine } from "@/lib/machine.text.ts";
import { usePrivacy } from "@/lib/privacy.ts";
import { browserName, sessionsOf, stageMode, type BrowserError, type BrowserSession, type OpenRequest } from "@/lib/browser.view.ts";
import { liveCallName } from "@/lib/browser.who.ts";
import { hashHref, parseHash } from "@/lib/hash.route.ts";
import { call, whyOf } from "@/lib/managers.client.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { forgetDecoders } from "@/lib/use.browser.canvas.ts";
import { useBrowserFeed } from "@/lib/use.browser.feed.hooks.ts";
import { words } from "../../lang/lang.ts";

const DISMISS_KEY = "cm-browser-dismissed";
/** Recent pages and Profiles side by side on a wide page; a box with nothing beside it takes the whole row. */
export const BOXES = "grid grid-cols-1 items-start gap-4 @5xl:grid-cols-2 [&>:only-child]:col-span-full";

/** A refusal gets the page banner, unless the open stage, a session just ended or a detected browser's card covers it. */
export function showsBanner(error: BrowserError | null, staged: boolean, endedId: string | null): error is BrowserError {
  return !!error && !staged && error.id !== endedId && !isDetectedId(error.id ?? "");
}

const hashNow = () => (typeof location === "undefined" ? "" : location.hash);

/** The hash params (`session`, `pop`, `tab`, `open`, `profile`), kept current on hashchange; empty on the server render. */
function useParams(): URLSearchParams {
  const [hash, setHash] = useState(hashNow);
  useEffect(() => {
    const onChange = () => setHash(hashNow());
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return parseHash(hash).params;
}

type Notice = { tone: "success" | "danger"; text: string; action?: { label: string; onClick: () => void } } | null;
const enc = encodeURIComponent;
type BrowserTab = "live" | "history";

const SAY = words(
  {
    live: "Live", history: "History", retry: "Retry", undo: "Undo",
    sessions: "browser sessions", profiles: "profiles", loadingProfiles: "Loading profiles", reconnecting: "Reconnecting…", readOnly: "This device can look, but not open or remove.",
    savedLogin: (profile: string) => `Saved the login of profile ${profile}.`, closed: "Closed the browser.", noteSaved: "Saved the note.", closeIdle: "Close your idle one",
    title: "Browser", views: "Browser views",
    ownBody: "The page closes. The profile keeps its logins.", agentBody: "The agent loses the page it works in. The profile keeps its logins.", endSession: "End session",
  },
  {
    live: "Live", history: "History", retry: "Coba lagi", undo: "Batalkan",
    sessions: "sesi browser", profiles: "profil", loadingProfiles: "Memuat profil", reconnecting: "Menyambung lagi…", readOnly: "Perangkat ini bisa melihat, tetapi tidak bisa membuka atau menghapus.",
    savedLogin: (profile) => `Login profil ${profile} sudah disimpan.`, closed: "Browser sudah ditutup.", noteSaved: "Catatan disimpan.", closeIdle: "Tutup yang sedang diam",
    title: "Browser", views: "Tampilan browser",
    ownBody: "Halaman ditutup. Profil tetap menyimpan loginnya.", agentBody: "Agent kehilangan halaman tempatnya bekerja. Profil tetap menyimpan loginnya.", endSession: "Akhiri sesi",
  },
);
const BROWSER_TABS: readonly TabItem<BrowserTab>[] = [{ id: "live", get label() { return SAY().live; } }, { id: "history", get label() { return SAY().history; } }];

/** `#/browser`: what is going on, one field to open a page, the live browsers, what is worth doing, recent pages and profiles; `?tab=history` is the History tab. */
export function BrowserPage() {
  const now = useNow(SECOND_TICK_MS);
  const params = useParams();
  const readOnly = useWriteStatus().status === "read-only";
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  const { feed, sessions: pushed, connected, error, clearError } = useBrowserFeed();
  useEffect(() => { if (connected) reload(); }, [connected, reload]);
  // Only this page's socket is down. A lost line is said by the status bar or the top bar's chip, not here a second time.
  const dropped = useDropSign(!connected && pushed !== null);
  const { fetched, profiles, places, managers, facts } = useBrowserData(tick, pushed);
  const sessions: BrowserSession[] = pushed ?? sessionsOf(fetched.data);
  // Browsers started outside claude-manager: fetched with the list, then pushed with each bevent.
  const [pushedSeen, setPushedSeen] = useState<SeenView[] | null>(null);
  useEffect(() => (feed ? feed.on("seen", (p) => setPushedSeen(p.seen)) : undefined), [feed]);
  const seen: SeenView[] = pushedSeen ?? (Array.isArray(fetched.data?.seen) ? (fetched.data.seen as SeenView[]) : []);
  const known = pushed !== null || fetched.data !== undefined;
  useEffect(() => { if (known) forgetDecoders([...sessions, ...seen].map((s) => s.id)); }, [known, sessions, seen]);
  // Leaving the page frees every kept picture.
  useEffect(() => () => forgetDecoders([]), []);

  const tab: BrowserTab = params.get("tab") === "history" ? "history" : "live";
  const [stageId, setStageId] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice>(null);
  const [busy, setBusy] = useState(false);
  const [loginTo, setLoginTo] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [, setDismissals] = useState(0);
  const staged = sessions.find((s) => s.id === stageId) ?? null;
  // The session ended under an open stage: close it instead of showing a frozen picture.
  useEffect(() => { if (stageId && fetched.data !== undefined && !staged) setStageId(null); }, [stageId, staged, fetched.data]);
  const openStage = (id: string) => { clearError(); setStageId(id); };
  // `#/browser?session=<id>` (the owner's needs-you link) and a just-started browser open their stage once listed, once each.
  const linked = params.get("session");
  const [want, setWant] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  useEffect(() => { if (linked) setWant(linked); }, [linked]);
  useEffect(() => {
    if (!want || want === opened || !sessions.some((s) => s.id === want)) return;
    setOpened(want);
    setStageId(want);
  }, [want, opened, sessions]);
  // A window popped out of the Workspace panel (`pop=1`) has nothing behind the view: Close closes the window.
  const closeStage = useCallback(() => { if (typeof location !== "undefined" && parseHash(location.hash).params.get("pop") === "1") window.close(); else setStageId(null); }, []);

  const closeNotice = useCallback(() => setNotice(null), []);
  // A failure says why and offers Retry, which runs the same action again.
  const act = async (fn: () => Promise<Outcome>) => {
    setBusy(true);
    try {
      const { tone, text, undo } = await fn();
      setNotice({ tone, text, action: undo && { label: SAY().undo, onClick: () => void act(undo) } });
    } catch (e) {
      setNotice({ tone: "danger", text: whyOf(e), action: { label: SAY().retry, onClick: () => void act(fn) } });
    } finally {
      setBusy(false);
      reload();
    }
  };
  const done = (text: string): Outcome => ({ tone: "success", text });
  const start = async (req: OpenRequest) => {
    setBusy(true);
    setStartError(null);
    try {
      const { session } = await call<{ session: BrowserSession }>("POST", SESSIONS, req);
      setLoginTo(null);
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
    setStartError(null);
    return done(s.login ? SAY().savedLogin(s.profile) : SAY().closed);
  });
  // Ending an agent's session (or any from a tile) asks first: the agent loses the page it works in.
  const [askEnd, setAskEnd] = useState<BrowserSession | null>(null);
  const confirmEnd = () => { const s = askEnd; setAskEnd(null); if (s) end(s); };
  const trash = (names: string[], picked?: boolean) => void act(() => trashProfiles(names, picked));
  const privacy = usePrivacy(tick);
  const saveNote = (name: string, note: string) => void act(async () => { await call("POST", `${PROFILES}/${enc(name)}/note`, { note }); return done(SAY().noteSaved); });

  const profileList = Array.isArray(facts.profiles) ? facts.profiles : [];
  const cards = Array.isArray(facts.recent) ? recentCards(facts.recent, managers, now) : facts.recent;
  // Long lists show 20 tiles, then "Show more"; our sessions come before the ones started outside.
  const { left, more } = useShowMore<unknown>([...sessions, ...seen]);
  const shownCount = sessions.length + seen.length - left;
  const sessionsFailed = fetched.error && pushed === null ? fetched.error : null;
  const loadingSessions = fetched.loading && pushed === null;
  // The cap is full: the way out is only ever one of the owner's own browsers.
  const idle = idleOwn(sessions, facts.cap, seen.length + (facts.video ?? 0));
  // A connected feed keeps the list current whatever the reads do.
  const stale = connected ? null : staleLine([fetched], now);

  const t = SAY();
  const goTab = (next: BrowserTab) => { location.hash = hashHref("/browser", next === "history" ? { tab: next } : {}); };
  return (
    <div className="@container flex flex-col gap-4">
      <PageHeader title={t.title} icon={Globe} description={<BrowserVerdictLine verdict={browserVerdict({ ...facts, seen: seen.length, stale }, now)} onTakeOver={readOnly ? undefined : (id) => { openStage(id); feed?.control(id, true); }} />}
        tabs={<Tabs items={BROWSER_TABS} value={tab} onChange={goTab} label={t.views} idBase="browser" variant="segment" />} />
      {notice && <Toast tone={notice.tone} onClose={closeNotice} action={notice.action}>{notice.text}</Toast>}
      {dropped && <p role="status" className="text-xs text-muted-foreground">{t.reconnecting}</p>}
      {tab === "history" && (
        <div id="browser-panel-history" role="tabpanel" aria-labelledby="browser-tab-history">
          <BrowserHistory managers={managers} now={now} linked={params.get("open")} profile={params.get("profile")} />
        </div>
      )}
      {tab === "live" && (
        <div id="browser-panel-live" role="tabpanel" aria-labelledby="browser-tab-live" className="flex flex-col gap-4">
          {readOnly
            ? <p className="text-xs text-muted-foreground">{t.readOnly}</p>
            : <StartBar choices={profileChoices(profileList, sessions, managers, now)} places={startPlaces(readRecentUrls(), places)} busy={busy}
                error={loginTo === null ? startError : null} onStart={(req) => void start(req)}
                wayOut={idle && <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" disabled={busy} onClick={() => end(idle)}>{t.closeIdle}</Button>} />}
          {showsBanner(error, staged !== null, endedId) && <NoticeBar tone="danger" onClose={clearError}>{error.error}</NoticeBar>}
          {sessionsFailed
            ? <LoadError what={t.sessions} message={sessionsFailed.message} onRetry={reload} />
            : (loadingSessions || sessions.length + seen.length > 0) && (
              <BrowserGrid sessions={sessions.slice(0, shownCount)} seen={seen.slice(0, Math.max(0, shownCount - sessions.length))} loading={loadingSessions} feed={feed} connected={connected}
                stageId={stageId} onOpen={openStage} onNew={() => document.getElementById(START_FIELD_ID)?.focus()} now={now} onEnd={setAskEnd} managers={managers} />
            )}
          <ShowMore left={left} onMore={more} />
          <BrowserAdviceList advice={browserAdvice(facts, readDismissed(DISMISS_KEY, now), now)} profiles={profileList} readOnly={readOnly} busy={busy} onTrash={trash}
            onDismiss={(id) => { dismiss(DISMISS_KEY, id, Date.now()); setDismissals((n) => n + 1); }} />
          <div className={BOXES}>
            <RecentCards cards={cards} readOnly={readOnly} busy={busy} onRetry={reload} onOpen={(c) => void start({ profile: c.profile, url: c.url })} />
            {profiles.error && profiles.data === undefined
              ? <LoadError what={t.profiles} message={profiles.error.message} onRetry={reload} />
              : profiles.data === undefined ? <Skeleton label={t.loadingProfiles} rows={3} className="rounded-lg bg-card" />
              : <BrowserProfiles profiles={profileList} sessions={sessions} managers={managers} now={now} busy={busy} readOnly={readOnly} privacy={privacy}
                  onOpen={(name) => void start({ profile: name, url: GOOGLE_HOME })} onLogin={(name) => { setStartError(null); setLoginTo(name); }} onTrash={(name) => trash([name], true)} onNote={saveNote} />}
          </div>
        </div>
      )}
      {staged && <BrowserStage session={staged} feed={feed} connected={connected} now={now} error={error?.id === staged.id ? error : null} onClose={closeStage} onEnd={(s) => (stageMode(s) === "shared" ? setAskEnd(s) : end(s))} busy={busy} managers={managers} />}
      <ConfirmDialog open={askEnd !== null} title={askEnd ? `${endLabel(askEnd)}: ${browserName(askEnd, liveCallName(askEnd, managers))}?` : ""} body={askEnd?.startedBy === "owner" ? t.ownBody : t.agentBody} confirmLabel={askEnd ? endLabel(askEnd) : t.endSession} destructive busy={busy} onConfirm={confirmEnd} onCancel={() => setAskEnd(null)} />
      <LoginDialog profile={staged ? null : loginTo} busy={busy} error={startError} onStart={(req) => void start(req)} onCancel={() => setLoginTo(null)} />
    </div>
  );
}
