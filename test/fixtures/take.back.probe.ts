// test-only: sends one message through useWorkspaceSend (mini.react.ts), asks for it back while the server answers `argv[2]`, asks again when
// nobody answered, and prints what the page then has. `argv[3]`: the id the message was tried under before.
import { render } from "./mini.react.ts";

const asked: { path: string; uuid: string }[] = [];
let fails = process.argv[2] === "lost" ? 4 : 0; // the first ask and its three repeats
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  if (String(url).includes("/api/session")) return Response.json({ token: "t" });
  const path = String(url).split("/").at(-1)!;
  asked.push({ path, uuid: (JSON.parse(String(init?.body)) as { uuid: string }).uuid });
  if (path === "messages") return Response.json({ accepted: true });
  if (fails-- > 0) throw new TypeError("network");
  return Response.json({ takenBack: process.argv[2] !== "read" });
}) as unknown as typeof fetch;
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = ((fn: () => void) => realTimeout(fn, 0)) as unknown as typeof setTimeout; // the waits between two asks
const { useWorkspaceSend } = await import("../../src/web/lib/workspace.send.ts");

let out: ReturnType<typeof useWorkspaceSend>;
const draw = () => (out = render(() => useWorkspaceSend("m1")));
draw();
const sent = out!.send("wrong words", [{ id: "p1", name: "a.png" }], false, false, false, undefined, process.argv[3] || undefined);
draw();
await sent;
draw();
const key = out!.pending[0]!.key;
const early = out!.take(key); // on its way: only the host may say it is not
const states: (string | undefined)[] = [];
const ask = async () => { const p = out.back(key); const twice = out.back(key); draw(); states.push(out.pending[0]!.back); const ok = await p; await twice; draw(); states.push(out.pending[0]!.back); return ok; };
let gone = await ask();
if (process.argv[2] === "lost") gone = await ask();
const taken = out!.take(key);
draw();
console.log(JSON.stringify({ gone, early, states, taken, left: out!.pending.length, uuids: [...new Set(asked.map((a) => a.uuid))].length, sends: asked.filter((a) => a.path === "messages").length, asks: asked.filter((a) => a.path === "take-back").length, uuid: asked[0]!.uuid }));
process.exit(0);
