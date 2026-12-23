import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { InboxPeople, mayText, PeopleList, writeTarget, type PeopleListProps } from "../src/web/components/inbox.people.tsx";
import { inviteProgress, InviteSteps, OLD_VERSION_NOTE, tellSentence, type MadeInvite } from "../src/web/components/peers.invite.tsx";
import { AutoReplies, MessagesSettingsView, type MessagesData } from "../src/web/components/settings.messages.tsx";
import type { PeerContact, PeersOverview, PeerThread } from "../src/web/lib/peers.client.ts";

const NOW = Date.UTC(2026, 11, 22, 12, 0);
const noop = () => {};
const manager = (handle: string, call: string) => ({ handle, address: handle, label: call, name: null, call, status: "idle", task: null });
const contact = (over: Partial<PeerContact> = {}): PeerContact => ({
  deviceId: "A".repeat(16), tag: "AAAA", name: "budi-mbp", trust: "contact", blocked: false, lastSeen: null, online: true, projects: [],
  state: "active", perms: { directory: true, call: true, projects: null }, via: null, ...over,
});
const rina = contact({ deviceId: "C".repeat(16), name: "rina-pc", state: "pending" });
const overview = (over: Partial<PeersOverview> = {}): PeersOverview => ({ me: { deviceId: "7".repeat(16), tag: "7777", name: "air", hidden: [], projects: [] }, contacts: [], invites: [], linking: [], ...over });
const made: MadeInvite = { link: "cm-link:abc", expiresAt: NOW + 3_600_000, mine: false, known: [] };
const steps = (over: Partial<Parameters<typeof InviteSteps>[0]> = {}) =>
  renderToStaticMarkup(<InviteSteps made={made} contacts={[]} copied={false} now={NOW} onCopy={noop} onRenew={noop} onAccept={noop} {...over} />);
const live = (html: string) => /aria-current="step"[^>]*>(.*?)<\/li>/.exec(html)?.[1];

/** Clicks the element labelled `label`, expanding the list's own hook-free components on the way. */
function click(node: ReactNode, label: string): boolean {
  if (Array.isArray(node)) return node.some((n) => click(n as ReactNode, label));
  if (!isValidElement(node)) return false;
  const props = node.props as { "aria-label"?: string; onClick?: () => void; children?: ReactNode };
  if (props["aria-label"] === label && props.onClick) { props.onClick(); return true; }
  const name = typeof node.type === "function" ? node.type.name : "";
  if (["PeopleList", "Group", "Person"].includes(name)) return click((node.type as (p: unknown) => ReactNode)(node.props), label);
  return click(props.children, label);
}

describe("guided connect", () => {
  // The panel asks where the dashboard is opened from.
  const before = Object.getOwnPropertyDescriptor(globalThis, "location");
  beforeAll(() => { Object.defineProperty(globalThis, "location", { configurable: true, value: { origin: "http://localhost", pathname: "/", hash: "", hostname: "localhost" } }); });
  afterAll(() => { if (before) Object.defineProperty(globalThis, "location", before); else Reflect.deleteProperty(globalThis, "location"); });

  test("the live step follows the code: made, copied, entered, accepted", () => {
    expect(live(steps())).toBe("1 Send this code");
    expect(live(steps({ copied: true }))).toBe("2 They enter it");
    const waiting = steps({ contacts: [rina] });
    expect(live(waiting)).toBe("3 You accept");
    expect(waiting).toContain(">Accept<");
    const linked = steps({ contacts: [{ ...rina, state: "active" }], onHello: noop });
    expect(live(linked)).toBe("4 Say hello");
    expect(linked).toContain(">Say hello<");
    expect(linked).not.toContain("cm-link:abc");
  });

  test("the code step has the expiry, a sentence to send and the old-version note", () => {
    const html = steps();
    for (const s of ["Copy code", "Copy this sentence", "Works once. Ends at", "cm-link:abc"]) expect(html).toContain(s);
    expect(html).toContain(OLD_VERSION_NOTE.replace("'", "&#x27;"));
    expect(tellSentence(made)).toContain("paste this: cm-link:abc");
    expect(tellSentence({ ...made, mine: true })).toContain("This is one of my devices");
  });

  test("an unused code expires; a device that was already linked is not taken for the new one", () => {
    const html = steps({ now: made.expiresAt });
    expect(html).toContain("This code expired");
    expect(html).toContain("Make a new code");
    expect(html).not.toContain("cm-link:abc");
    expect(inviteProgress({ ...made, known: [rina.deviceId] }, [rina], false, NOW).joined).toBeNull();
    expect(inviteProgress(made, [contact({ trust: "mine" })], false, NOW).joined).toBeNull();
  });

  test("join prefills the code; add opens the three choices", () => {
    const joining = renderToStaticMarkup(<InboxPeople onClose={noop} onWrite={noop} onUsed={noop} join="cm-link:xyz" />);
    expect(joining).toContain('value="cm-link:xyz"');
    expect(live(joining)).toBe("2 You enter it");
    expect(live(renderToStaticMarkup(<InboxPeople onClose={noop} onWrite={noop} onUsed={noop} join="" />))).toBe("2 You enter it"); // "I have a code" of the first run
    const adding = renderToStaticMarkup(<InboxPeople onClose={noop} onWrite={noop} onUsed={noop} add />);
    for (const s of ["Invite a friend", "I have a code", "Another computer of mine", "Back to people"]) expect(adding).toContain(s);
    expect(renderToStaticMarkup(<InboxPeople onClose={noop} onWrite={noop} onUsed={noop} />)).toContain("Loading people");
  });
});

describe("people list", () => {
  const calls: unknown[] = [];
  const props = (over: Partial<PeopleListProps> = {}): PeopleListProps => ({
    data: overview({ contacts: [contact({ projects: [{ project: "p", managers: [manager("B/x", "Rusa"), manager("B/c", "Central")] }] }), rina] }),
    threads: [], now: NOW, links: new Map(), onWrite: (t) => calls.push(["write", t]), onDetails: (d) => calls.push(["details", d]),
    onAccept: (d) => calls.push(["accept", d]), onDecline: (d) => calls.push(["decline", d]), onCancelInvite: noop, onConnect: noop, ...over,
  });

  test("requests come first, friends say what they may do, and this computer is last", () => {
    const html = renderToStaticMarkup(<PeopleList {...props()} />);
    const at = ["Requests", "rina-pc", "Friends", "budi-mbp", "Online · They can only talk", "This computer"].map((s) => html.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  test("a device that has not given its managers yet says so; Write works once there is a conversation", () => {
    const data = overview({ contacts: [contact({ listed: false })] });
    const html = renderToStaticMarkup(<PeopleList {...props({ data })} />);
    expect(html).toContain("Online · They can only talk · Getting its managers…");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*title="Getting its managers…"[^>]*>Write</);
    const thread = { id: "t1", lastAt: 1, kind: "friend", people: [{ name: "x", animal: null, device: "budi-mbp", project: null }] } as unknown as PeerThread;
    expect(renderToStaticMarkup(<PeopleList {...props({ data, threads: [thread] })} />)).not.toContain('disabled=""');
  });

  test("Write, Details, Accept and Decline act on the right person", () => {
    calls.length = 0;
    const tree = <PeopleList {...props()} />;
    for (const l of ["Write to budi-mbp", "Details of budi-mbp", "Accept rina-pc", "Decline rina-pc", "Details of this computer"]) expect([l, click(tree, l)]).toEqual([l, true]);
    expect(calls).toEqual([["write", { handle: "B/c" }], ["details", "A".repeat(16)], ["accept", rina.deviceId], ["decline", rina.deviceId], ["details", "me"]]);
  });

  test("Write continues the newest conversation, else needs a manager", () => {
    const thread = (id: string, lastAt: number) => ({ id, lastAt, kind: "friend", people: [{ name: "x", animal: null, device: "budi-mbp", project: null }] }) as unknown as PeerThread;
    expect(writeTarget(contact(), [thread("old", 1), thread("new", 2)])).toEqual({ threadId: "new" });
    expect(writeTarget(contact(), [])).toBeNull();
    expect(mayText(contact({ blocked: true }))).toBe("Blocked");
  });

  test("first run explains how to connect; another device's name is plain text", () => {
    const html = renderToStaticMarkup(<PeopleList {...props({ data: overview() })} />);
    expect(html).toContain("Talk with a friend&#x27;s computer");
    expect(html).toContain("Send them a code. Once they join, you can message each other.");
    expect(renderToStaticMarkup(<PeopleList {...props({ data: overview({ contacts: [contact({ name: "<img src=x>" })] }) })} />)).not.toContain("<img");
  });
});

describe("Settings › Messages", () => {
  const data: MessagesData = {
    settings: { talk: true, stopAll: false, expiryDays: 7, managersOff: [], devicesOff: [] },
    devices: [{ deviceId: "A", name: "budi-mbp" }], managers: Array.from({ length: 9 }, (_, i) => ({ handle: `d/${i}`, label: `m${i}` })),
    friends: [contact({ perms: { directory: true, call: false, projects: null } })],
  };
  const view = (d: MessagesData | null) => renderToStaticMarkup(<MessagesSettingsView data={d} busy={false} dataVersion={0} onSave={noop} onReply={noop} onDirect={noop} />);

  test("has every setting, the switches folded with a search when many, and the audit fold", () => {
    const html = view(data);
    for (const s of ["Stop all", "Messages wait", "Managers may message other managers", "Devices (1)", "Managers (9)", "Search devices and managers", "budi-mbp", "Show the audit log"]) expect(html).toContain(s);
    expect(view({ ...data, managers: [] })).not.toContain("Search devices");
    expect(view({ ...data, settings: { ...data.settings, stopAll: true } })).toContain("Resume");
  });

  test("automatic replies show the stored grant", () => {
    expect(renderToStaticMarkup(<AutoReplies friends={data.friends} busy={false} onReply={noop} />)).not.toContain("checked");
    expect(renderToStaticMarkup(<AutoReplies friends={[contact()]} busy={false} onReply={noop} />)).toContain("checked");
  });
});
