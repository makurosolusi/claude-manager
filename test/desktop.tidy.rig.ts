import { expect } from "bun:test";
import type { ActResult, Agent, Step } from "../src/desktop/desktop.types.ts";
import { A, desk, makeRig, type Rig, type Win } from "./desktop.rig.ts";

// What the tests about dropping text share: desktop.tidy.proof.test.ts and desktop.tidy.young.test.ts.

export const NOTES: Win = { id: 6, pid: 10, title: "Notes" };
export const MAIL: Win = { id: 7, pid: 1, title: "Inbox" };
export const start = (...wins: Win[]) => {
  const r = makeRig();
  return { r, mac: desk(r, wins.map((w) => ({ ...w, ...(w.tabs ? { tabs: [...w.tabs] } : {}) }))) };
};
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
