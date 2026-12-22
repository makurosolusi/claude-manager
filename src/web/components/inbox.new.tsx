import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ArrowLeft } from "lucide-react";
import { ManagerAvatar, animalOf } from "@/components/manager.avatar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { CENTRAL_NAME } from "@/lib/central.ts";
import { couldnt } from "@/lib/error.copy.ts";
import type { Conversation } from "@/lib/inbox.conversations.ts";
import { rowName } from "@/lib/inbox.view.ts";
import { fetchPeers, openThread, presenceText, type PeerContact, type PeerManager, type PeerProject, type PeersOverview } from "@/lib/peers.client.ts";

const TITLE_MAX = 60;

/** Someone the owner can write to: a person (their device) or one of their managers. */
export interface Target {
  key: string;
  name: string;
  /** Where they are and what they work on. */
  detail: string;
  animal: string | null;
  /** The device's name as the conversation list shows it. */
  device: string;
  /** Set for one manager: its name and project as the list shows them. */
  manager?: { name: string; project: string };
  /** The handle a new conversation goes to. */
  handle: string;
  /** A person's managers, to find the conversation with any of them. */
  handles: string[];
  local: boolean;
}
export interface TargetGroup { label: "Friends" | "My devices" | "This computer"; targets: Target[] }
export interface Unavailable { name: string; why: string }

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
/** A manager's name as the thread list writes it (peers.api.review.ts). */
const shownName = (m: PeerManager): string => (m.call ? capital(m.call) : m.name ?? m.label);
const managersOf = (projects: PeerProject[]) => projects.flatMap((p) => p.managers.map((m) => ({ m, project: p.project })));
const isCentral = (m: PeerManager): boolean => shownName(m) === CENTRAL_NAME || m.name === CENTRAL_NAME;

/** The conversation with them that moved last, or undefined. */
export function newestWith(list: readonly Conversation[], t: Target): Conversation | undefined {
  const matches = (c: Conversation) => c.kind === "thread" && (c.group === "local") === t.local
    && c.people.some((p) => p.device === t.device && (!t.manager || (p.name === t.manager.name && p.project === t.manager.project)));
  return [...list].filter(matches).sort((a, b) => (b.lastAt ?? -Infinity) - (a.lastAt ?? -Infinity))[0];
}

/** Who a new conversation with a person goes to: Central, else a running manager, else the first one. */
const defaultManager = (all: ReturnType<typeof managersOf>): PeerManager => (all.find((x) => isCentral(x.m)) ?? all.find((x) => x.m.status === "running") ?? all[0]!).m;

function managerTargets(device: string, projects: PeerProject[], local: boolean): Target[] {
  return managersOf(projects).map(({ m, project }) => ({
    key: m.handle, name: shownName(m), detail: `${project} · ${device}`, animal: m.animal ?? null, device, manager: { name: shownName(m), project }, handle: m.handle, handles: [m.handle], local,
  }));
}

function contactTargets(c: PeerContact, now: number): Target[] {
  const all = managersOf(c.projects);
  const person: Target = { key: c.deviceId, name: c.name, detail: presenceText(c, now), animal: null, device: c.name, handle: defaultManager(all).handle, handles: all.map((x) => x.m.handle), local: false };
  return [person, ...managerTargets(c.name, c.projects, false)];
}

/** The people and managers to choose from, grouped, and those who cannot be written to with the reason. */
export function newTargets(o: PeersOverview, now = Date.now()): { groups: TargetGroup[]; unavailable: Unavailable[] } {
  const unavailable: Unavailable[] = [];
  const reachable = [...o.contacts].sort((a, b) => a.name.localeCompare(b.name)).filter((c) => {
    const why = c.blocked ? "Blocked. Unblock them in People to write."
      : c.state === "pending" ? "Waiting for you to accept them in People."
      : managersOf(c.projects).length === 0 ? "They share no manager with you, so there is nobody to write to yet." : null;
    if (why) unavailable.push({ name: c.name, why });
    return !why;
  });
  const groups: TargetGroup[] = [
    { label: "Friends", targets: reachable.filter((c) => c.trust !== "mine").flatMap((c) => contactTargets(c, now)) },
    { label: "My devices", targets: reachable.filter((c) => c.trust === "mine").flatMap((c) => contactTargets(c, now)) },
    { label: "This computer", targets: managerTargets(o.me.name, o.me.projects, true) },
  ];
  return { groups: groups.filter((g) => g.targets.length > 0), unavailable };
}

export const searchTargets = (groups: readonly TargetGroup[], query: string): TargetGroup[] => {
  const q = query.trim().toLowerCase();
  return groups.map((g) => ({ ...g, targets: g.targets.filter((t) => !q || `${t.name} ${t.detail} ${t.device}`.toLowerCase().includes(q)) })).filter((g) => g.targets.length > 0);
};

/** The list to choose from: a row opens the newest conversation or starts one; "New topic" always starts one. */
export function Choices({ groups, unavailable, conversations, onOpen, onCompose }: {
  groups: readonly TargetGroup[]; unavailable: readonly Unavailable[]; conversations: readonly Conversation[];
  onOpen: (conversationId: string) => void; onCompose: (t: Target) => void;
}) {
  return (
    <>
      {groups.map((g) => (
        <section key={g.label} aria-label={g.label}>
          <h3 className="bg-muted/40 px-3 py-1 text-xs font-semibold text-muted-foreground uppercase">{g.label}</h3>
          <ul className="divide-y">
            {g.targets.map((t) => {
              const open = newestWith(conversations, t);
              return (
                <li key={t.key} className="flex min-w-0 items-center gap-2 pr-2">
                  <button type="button" onClick={() => (open ? onOpen(open.id) : onCompose(t))} title={open ? `Open ${rowName(open)}` : undefined}
                    className="focus-ring flex min-h-11 min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left hover:bg-accent/50">
                    {animalOf(t.animal) ? <span aria-hidden><ManagerAvatar animal={t.animal} size={32} /></span>
                      : <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-semibold text-muted-foreground">{t.name.charAt(0).toUpperCase()}</span>}
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate text-sm font-medium">{t.name}</span>
                      <span className="truncate text-xs text-muted-foreground">{t.detail}</span>
                    </span>
                  </button>
                  {open && <Button type="button" size="sm" variant="ghost" className="min-h-11 shrink-0" aria-label={`New topic with ${t.name}`} onClick={() => onCompose(t)}>New topic</Button>}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {unavailable.length > 0 && (
        <section aria-label="Can't be written to">
          <h3 className="bg-muted/40 px-3 py-1 text-xs font-semibold text-muted-foreground uppercase">Can't be written to</h3>
          <ul className="divide-y">
            {unavailable.map((u) => (
              <li key={u.name} className="px-3 py-2 text-xs text-muted-foreground [overflow-wrap:anywhere]"><span className="font-medium text-foreground">{u.name}</span> · {u.why}</li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

/** The first message of a new conversation; its first line becomes the title. */
function Compose({ target, onSent }: { target: Target; onSent: (threadId: string) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function send(e: FormEvent) {
    e.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    setError(null);
    try {
      onSent((await openThread(target.handle, body, body.split("\n")[0]!.slice(0, TITLE_MAX))).thread);
    } catch (err) {
      setError(couldnt(`send the message to ${target.name}`, err instanceof Error ? err.message : String(err)));
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(e) => void send(e)} className="mt-auto flex flex-col gap-2 p-3">
      <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">To <span className="font-medium text-foreground">{target.name}</span> · {target.detail}</p>
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
      <textarea autoFocus aria-label={`Message to ${target.name}`} placeholder={`Write to ${target.name}…`} rows={3} value={text} onChange={(e) => setText(e.target.value)}
        className="focus-ring w-full resize-none rounded-md border bg-transparent px-3 py-2 text-base sm:text-sm" />
      <Button type="submit" className="min-h-11 self-end" disabled={busy || !text.trim()}>{busy ? "Sending…" : "Send"}</Button>
    </form>
  );
}

interface Props {
  conversations: readonly Conversation[];
  /** A handle chosen elsewhere (People): go straight to them. */
  handle?: string;
  onOpen: (conversationId: string) => void;
  onClose: () => void;
}

/** New message: choose who, then their newest conversation opens or a first message is written. */
export function InboxNew({ conversations, handle, onOpen, onClose }: Props) {
  const [overview, setOverview] = useState<PeersOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<Target | null>(null);
  const load = useCallback(() => {
    setError(null);
    fetchPeers().then(setOverview, (e: unknown) => setError(couldnt("load who you can write to", e instanceof Error ? e.message : String(e))));
  }, []);
  useEffect(load, [load]);
  const all = overview ? newTargets(overview) : null;
  const preset = handle ? all?.groups.flatMap((g) => g.targets).find((t) => t.handle === handle || t.handles.includes(handle)) : undefined;
  const target = chosen ?? preset;
  const groups = all ? searchTargets(all.groups, query) : [];
  return (
    <>
      <div className="flex items-center gap-2 border-b px-2 py-1">
        <Button type="button" variant="ghost" size="sm" className="min-h-11" onClick={() => (chosen ? setChosen(null) : onClose())}><ArrowLeft aria-hidden />Back</Button>
        <h2 className="text-sm font-semibold">New message</h2>
      </div>
      {target ? <Compose key={target.key} target={target} onSent={(id) => onOpen(`t:${id}`)} /> : (
        <>
          <div className="p-3"><Input type="search" autoFocus aria-label="Search people and managers" placeholder="Search people and managers" value={query} onChange={(e) => setQuery(e.target.value)} className="min-h-11" /></div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {error && <div role="alert" className="flex flex-wrap items-center gap-2 px-3 text-sm text-tone-danger-fg">{error}<Button size="sm" variant="outline" onClick={load}>Try again</Button></div>}
            {!all && !error && <p role="status" className="px-3 text-sm text-muted-foreground">Loading…</p>}
            {all && <Choices groups={groups} unavailable={query ? [] : all.unavailable} conversations={conversations} onOpen={onOpen} onCompose={setChosen} />}
            {all && groups.length === 0 && <p role="status" className="px-3 py-2 text-sm text-muted-foreground">{query ? "Nobody by that name." : "There is nobody to write to yet. Add people in People."}</p>}
          </div>
        </>
      )}
    </>
  );
}
