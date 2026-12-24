// test-only: a message sent through useWorkspaceSend (mini.react.ts) while the chat works, then the page is left and opened again on the
// record the host has. Prints what each mount lists.
import { render, unmount } from "./mini.react.ts";

let sends = 0;
globalThis.fetch = (async (url: string) => {
  if (String(url).includes("/api/session")) return Response.json({ token: "t" });
  if (String(url).endsWith("/messages")) { sends++; return Response.json({ accepted: true }); }
  return Response.json({ takenBack: true });
}) as unknown as typeof fetch;
const { useWorkspaceSend } = await import("../../src/web/lib/workspace.send.ts");

let rec: Record<string, unknown> = { status: "working" };
let out: ReturnType<typeof useWorkspaceSend>;
const draw = (next?: Record<string, unknown>) => {
  if (next) rec = next;
  out = render(() => useWorkspaceSend("m1", undefined, rec as never));
  return out.pending.map((p) => ({ text: p.text, back: p.back, error: p.error, pictures: p.imageCount, bare: p.bare }));
};
draw();
const uuid = "00000000-0000-4000-8000-000000000001";
const sent = out!.send("first words", undefined, false, false, false, undefined, uuid);
draw();
await sent;
const waiting = [{ uuid, text: "first words" }, { uuid: "u2", text: "second\n\n[Owner is pointing at: button \"Save\" on /x (ref e1)]", images: 2 }, { uuid: "u3", text: "third" }];
const sameTab = draw({ status: "working", waiting });
unmount();
const back = draw();
await out!.back("u3");
const taken = draw({ status: "working", waiting: waiting.slice(0, 2) });
const read = draw({ status: "working", waiting: waiting.slice(1, 2) });
const kept = draw({ status: "suspended", waiting: waiting.slice(1, 2), unread: { uuids: ["u2"], his: 1 } });
const words = out!.take("u2")?.text;
const delivered = draw({ status: "working" });
console.log(JSON.stringify({ sameTab, back, taken, read, kept, words, delivered, sends }));
process.exit(0);
