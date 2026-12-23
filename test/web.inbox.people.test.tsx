import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { InboxPeople, managerTarget, PeopleList, personLine, type PeopleListProps } from "../src/web/components/inbox.people.tsx";
import { AutoReplies, MessagesSettingsView, type MessagesData } from "../src/web/components/settings.messages.tsx";
import { PHONE_MANAGE_HINT, type PeerContact, type PeersOverview, type PeerThread } from "../src/web/lib/peers.client.ts";

const NOW = Date.UTC(2026, 11, 22, 12, 0);
const noop = () => {};
const manager = (handle: string, call: string) => ({ handle, address: handle, label: call, name: null, call, status: "idle", task: null });
const contact = (over: Partial<PeerContact> = {}): PeerContact => ({
  deviceId: "A".repeat(16), tag: "AAAA", name: "budi-mbp", trust: "contact", blocked: false, lastSeen: null, online: true, projects: [],
  state: "active", perms: { directory: true, call: true, projects: null }, via: null, ...over,
});
const rina = contact({ deviceId: "C".repeat(16), name: "rina-pc", state: "pending" });
const overview = (over: Partial<PeersOverview> = {}): PeersOverview => ({ me: { deviceId: "7".repeat(16), tag: "7777", name: "air", hidden: [], projects: [] }, contacts: [], invites: [], linking: [], ...over });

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

describe("connect", () => {
  // The panel asks where the dashboard is opened from.
  const before = Object.getOwnPropertyDescriptor(globalThis, "location");
  beforeAll(() => { Object.defineProperty(globalThis, "location", { configurable: true, value: { origin: "http://localhost", pathname: "/", hash: "", hostname: "localhost" } }); });
  afterAll(() => { if (before) Object.defineProperty(globalThis, "location", before); else Reflect.deleteProperty(globalThis, "location"); });
  const panel = (over: Partial<Parameters<typeof InboxPeople>[0]>) => renderToStaticMarkup(<InboxPeople onClose={noop} onWrite={noop} onUsed={noop} {...over} />);

  test("a code from a link waits in the box; Connect someone goes straight to the code, without a choice first", () => {
    const joining = panel({ join: "cm-link:7K3Q000000000000-ABCDEFGHJKMNPQRS" });
    expect(joining).toContain("7K3Q000000000000");
    expect(panel({ join: "" })).toContain("You are connected as soon as you paste it."); // "I have a code" of the first run
    const adding = panel({ add: true });
    expect(adding).toContain("Making a code…");
    expect(adding).toContain("Back to people");
    expect(adding).not.toContain("Another computer of mine");
    for (const html of [joining, adding]) expect(html).not.toContain('aria-label="Steps"');
    expect(panel({})).toContain("Loading people");
  });
});

describe("people list", () => {
  const calls: unknown[] = [];
  const props = (over: Partial<PeopleListProps> = {}): PeopleListProps => ({
    data: overview({ contacts: [contact({ projects: [{ project: "p", managers: [manager("B/x", "Rusa"), manager("B/c", "Central")] }] }), rina] }),
    threads: [], now: NOW, links: new Map(), onWrite: (t) => calls.push(["write", t]), onDetails: (d) => calls.push(["details", d]),
    onAccept: (d) => calls.push(["accept", d]), onDecline: (d) => calls.push(["decline", d]), onUnblock: (d) => calls.push(["unblock", d]), onCancelInvite: noop, onConnect: noop, ...over,
  });
  const row = (over: Partial<PeerContact>) => <PeopleList {...props({ data: overview({ contacts: [contact(over)] }) })} />;

  test("who waits for an Accept comes first, friends show only what is worth knowing, and this computer is last", () => {
    const html = renderToStaticMarkup(<PeopleList {...props()} />);
    const at = ["rina-pc joined with your code. Accept, then you can write to each other.", ">Accept<", ">Decline<", "Friends", "budi-mbp", ">Online<", "This computer"].map((s) => html.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    for (const gone of ["They can only talk", "Wants to link", "Waits for your Accept"]) expect(html).not.toContain(gone);
  });

  test("Write is always on: offline, not answered yet, no managers, no list yet; each says what is going on", () => {
    const cases: [Partial<PeerContact>, string][] = [
      [{ online: false, lastSeen: NOW - 5 * 60_000, projects: [{ project: "p", managers: [manager("B/x", "Rusa")] }] }, "Seen 5m ago"],
      [{ online: false, heard: false }, "budi-mbp has not answered yet. You can write: your messages are kept."],
      [{}, "You can write to budi-mbp. They share no managers yet."],
      [{ listed: false }, "Getting its managers…"],
    ];
    for (const [over, words] of cases) {
      const html = renderToStaticMarkup(row(over));
      expect(html).toContain(words);
      expect(html).toContain('aria-label="Write to budi-mbp"');
      expect(html).not.toContain('disabled=""');
    }
  });

  test("a blocked person has Unblock instead of a dead Write", () => {
    calls.length = 0;
    const tree = row({ blocked: true });
    const html = renderToStaticMarkup(tree);
    expect(html).toContain("Blocked. Nothing they write reaches you.");
    expect(html).not.toContain("Write to budi-mbp");
    expect(click(tree, "Unblock budi-mbp")).toBe(true);
    expect(calls).toEqual([["unblock", "A".repeat(16)]]);
  });

  test("Write goes to the person, never to a manager; Details, Accept and Decline act on the right one", () => {
    calls.length = 0;
    const tree = <PeopleList {...props()} />;
    for (const l of ["Write to budi-mbp", "Details of budi-mbp", "Accept rina-pc", "Decline rina-pc", "Details of this computer"]) expect([l, click(tree, l)]).toEqual([l, true]);
    expect(calls).toEqual([["write", { device: "A".repeat(16) }], ["details", "A".repeat(16)], ["accept", rina.deviceId], ["decline", rina.deviceId], ["details", "me"]]);
  });

  test("their managers are a second choice, each with its name; the rest behind a button", () => {
    const eight = Array.from({ length: 8 }, (_, i) => manager(`B/${i}`, `m${i}`));
    const html = renderToStaticMarkup(row({ projects: [{ project: "shop", managers: eight }] }));
    expect(html.match(/aria-label="Write to M\d, manager in shop"/g)).toHaveLength(4);
    expect(html).toMatch(/<button[^>]*>4 more</);
    const blocked = renderToStaticMarkup(row({ blocked: true, projects: [{ project: "shop", managers: eight }] }));
    expect(blocked).not.toContain("manager in shop");
  });

  test("a manager's name continues the newest conversation with it, else starts one", () => {
    const thread = (id: string, lastAt: number, name = "Rusa", project = "p") => ({ id, lastAt, kind: "friend", people: [{ name, animal: null, device: "budi-mbp", project }] }) as unknown as PeerThread;
    const m = manager("B/x", "rusa");
    expect(managerTarget("budi-mbp", "p", m, [thread("old", 1), thread("new", 2), thread("other", 3, "Gajah"), thread("else", 4, "Rusa", "q")])).toEqual({ threadId: "new" });
    expect(managerTarget("budi-mbp", "p", m, [])).toEqual({ handle: "B/x" });
  });

  test("on a paired phone the reason buttons are off stands in view", () => {
    const html = renderToStaticMarkup(<PeopleList {...props({ manageHint: PHONE_MANAGE_HINT })} />);
    expect(html).toContain(`>${PHONE_MANAGE_HINT}<`);
    expect(renderToStaticMarkup(<PeopleList {...props()} />)).not.toContain(PHONE_MANAGE_HINT);
  });

  test("first run explains how to connect; another device's name is plain text", () => {
    const html = renderToStaticMarkup(<PeopleList {...props({ data: overview() })} />);
    expect(html).toContain("Send someone a code. Once they join, you can write to each other.");
    expect(renderToStaticMarkup(row({ name: "<img src=x>" }))).not.toContain("<img");
  });

  test("the row stays quiet about what is normal, and says when messages were set to wait", () => {
    const online = contact({ projects: [{ project: "p", managers: [manager("B/x", "Rusa")] }] });
    expect(personLine(online, NOW)).toBe("Online");
    expect(personLine({ ...online, direct: true }, NOW)).toBe("Online");
    expect(personLine({ ...online, direct: false }, NOW)).toBe("Online · What they write to your managers waits for you");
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
