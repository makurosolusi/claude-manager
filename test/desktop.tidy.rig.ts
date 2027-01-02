import { expect } from "bun:test";
import { HelperError } from "../src/desktop/desktop.client.ts";
import type { Act, ActResult, Agent, Node, Snap, Step } from "../src/desktop/desktop.types.ts";
import { A, desk, makeRig, node, type Rig, type Win } from "./desktop.rig.ts";

// What the tests about closing share: desktop.tidy.test.ts, desktop.tidy.proof.test.ts and desktop.tidy.young.test.ts.

export const NOTES: Win = { id: 6, pid: 10, title: "Notes" };
export const MAIL: Win = { id: 7, pid: 1, title: "Inbox" };
/** The text area of a window; with tabs, of the one in front, and `text` is in the first. As with the real helper a look does not tell what is in it: that is read. */
export const AREA: Node = { ...node(900), role: "AXTextArea", name: "" };
/** A desk whose windows have a text area, and whose question behaves as the real helper's: behind other windows it gets no esc, and its Cancel takes it back, which `sent` calls "cancel 5". */
export function start(...wins: Win[]) {
  const r = makeRig(), mac = desk(r, wins.map((w) => ({ ...w, ...(w.tabs ? { tabs: [...w.tabs] } : {}) })));
  const { see, probe, act } = r.rig.on, names = new Map<string, string>();
  const at = ({ behind }: Record<string, unknown>) => mac.wins.find((w) => w.id === (behind as { windowId?: number } | undefined)?.windowId) ?? mac.wins[0]!;
  Object.assign(r.rig.on, {
    async see(f) {
      const { snap } = (await see!(f)) as unknown as { snap: Snap };
      for (const n of snap.nodes) names.set(`${snap.id} ${n.ref}`, n.name);
      return { snap: { ...snap, nodes: [...snap.nodes, AREA] } };
    },
    read: (f) => ({ text: ((f.at as { ref?: number } | undefined)?.ref === AREA.ref && !at(f).on && at(f).text) || "" }),
    probe(f) {
      if (f.behind !== undefined && (f.act as { keys?: string }).keys === "esc" && asking(r, at(f).id)) throw new HelperError("not-found", "Nothing in this window has the keyboard.");
      return probe!(f);
    },
    act(f) {
      const a = f.act as Act, w = at(f);
      if (a.verb === "choose" && a.path.at(-1) === "New Tab") return act!({ ...f, act: { verb: "key", keys: "cmd+t" } });
      const name = a.verb === "click" && "ref" in a.at ? names.get(`${a.snap} ${a.at.ref}`) : undefined;
      if (!["Cancel", "Batal"].includes(name ?? "") || !(mac.blind || asking(r, w.id))) return act!(f);
      const got = act!({ ...f, act: { verb: "key", keys: "esc" } });
      mac.sent.splice(-1, 1, `cancel ${w.id}`);
      return got;
    },
  } satisfies Rig["rig"]["on"]);
  return { r, mac };
}
/** The question of this window is open. */
export const asking = (r: Rig, id: number): boolean => !!r.deps.windows(true)?.some((w) => w.id === 5_000 + id);
/** How often esc was tried, also when the helper refused it. */
export const escs = (r: Rig): number => r.rig.calls.filter((c) => c.m === "probe" && (c.fields.act as { keys?: string }).keys === "esc").length;
export const key = (keys: string) => ({ do: "act", act: { verb: "key", keys } }) as const;
export const type = (text: string) => ({ do: "act", act: { verb: "type", text } }) as const;
export const to = (title: string) => ({ do: "front", place: { at: "window", title } }) as const;
export const app = (name: string) => ({ do: "app", name }) as const;
export async function list(r: Rig, steps: object[], agent: Agent = A) {
  const got = await r.broker.agent({ agent, do: "run", steps: steps.map((s, i) => ({ line: i + 1, text: "", ...s }) as Step) });
  if (!got.ok || !got.run) throw new Error(JSON.stringify(got));
  expect(got.run.stop).toBeUndefined();
  return got.run.done;
}
export const close = (r: Rig, agent: Agent = A): Promise<ActResult> => r.broker.agent({ agent, do: "release", close: true });
export const CLOSED: ActResult = { ok: true, tidied: ["Closed 1 window you had opened."] };
/** What a plain release says of one window with the agent's text. */
export const UNDECIDED: ActResult = {
  ok: true, undecided: true,
  tidied: ['Released, but 1 window still holds text you typed: "Untitled" in TextEdit. Was it a trial? claude-manager desktop release --close. Did the owner ask for it? claude-manager desktop release --keep.'],
};
