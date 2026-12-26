// test-only: useWorkspaceSend (mini.react.ts) fed the chat's record as the host pushes it; prints what the page lists after each step.
import { render } from "./mini.react.ts";

const sent: string[] = [];
let refuse = process.argv[2] === "retry";
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  if (String(url).includes("/api/session")) return Response.json({ token: "t" });
  const path = String(url).split("/").at(-1)!;
  if (path === "messages") sent.push((JSON.parse(String(init?.body)) as { uuid: string }).uuid);
  if (path === "messages" && refuse) return (refuse = false), Response.json({ error: "budget paused for today" }, { status: 409 });
  return Response.json(path === "messages" ? { accepted: true } : { takenBack: true });
}) as unknown as typeof fetch;
const { useWorkspaceSend } = await import("../../src/web/lib/workspace.send.ts");

type Rec = NonNullable<Parameters<typeof useWorkspaceSend>[2]>;
let rec: Rec = { status: "suspended" };
let out: ReturnType<typeof useWorkspaceSend>;
const draw = (next: Rec = rec) => (out = render(() => useWorkspaceSend("m1", undefined, (rec = next))));
const list = () => out.pending.map(({ key: _, ...p }) => p);
const two = [{ seq: 1, uuid: "u1", text: "first" }, { seq: 2, uuid: "u2", text: "second", images: true as const }];
const steps: Record<string, unknown> = {};

const scene = process.argv[2];
if (scene === "own") {
  draw();
  const done = out!.send("hello");
  draw();
  await done;
  draw({ status: "suspended", waitsBefore: 1, line: [{ seq: 1, uuid: sent[0]!, text: "hello" }] });
  steps.waiting = list();
  draw({ status: "working" });
  steps.sent = list();
} else if (scene === "retry") {
  draw();
  await out!.send("hello");
  draw();
  steps.failed = list();
  await Bun.sleep(5); // a later clock, so a time taken again would show
  out!.retry(out!.pending[0]!.key);
  await Bun.sleep(20);
  draw();
  steps.retried = list();
} else {
  draw({ status: "suspended", waitsBefore: 2, line: two });
  steps.waiting = list();
  draw({ status: "suspended", waitsBefore: 1, line: [...two] });
  steps.moved = list().map((p) => p.before);
  if (scene === "sent") {
    draw({ status: "working" });
    steps.sent = list();
  } else if (scene === "stopped") {
    draw({ status: "suspended" });
    steps.stopped = list();
    out!.retry(out!.pending[0]!.key);
    await Bun.sleep(20);
    steps.retried = sent;
  } else {
    steps.gone = await out!.back(out!.pending[0]!.key);
    draw({ status: "suspended", waitsBefore: 1, line: [two[1]!] });
    steps.after = list();
    steps.taken = out!.take(out!.pending[0]!.key);
    draw();
    steps.left = list().map((p) => p.text);
  }
}
console.log(JSON.stringify(steps));
process.exit(0);
