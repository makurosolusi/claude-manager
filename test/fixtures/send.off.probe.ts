// test-only: sends one message through useWorkspaceSend (mini.react.ts) while the server answers `argv[2]`, and prints what is left of it.
import { render } from "./mini.react.ts";

const down = { error: "claude-manager host is not running (/x/host/host.sock): ENOENT", action: "start-host" };
const answers: Record<string, () => Response> = {
  off: () => Response.json(down, { status: 503 }),
  refused: () => Response.json({ error: "budget paused for today" }, { status: 409 }),
};
globalThis.fetch = (async (url: string) => (String(url).includes("/api/session") ? Response.json({ token: "t" }) : answers[process.argv[2]!]!())) as unknown as typeof fetch;
const { useWorkspaceSend } = await import("../../src/web/lib/workspace.send.ts");

let back: unknown = null;
let out: ReturnType<typeof useWorkspaceSend>;
const draw = () => (out = render(() => useWorkspaceSend("m1", (key) => { back = out.take(key); })));
draw();
const sent = out!.send("rapikan halaman", [{ id: "p1", name: "a.png" } as never]);
draw();
const ok = await sent;
draw();
console.log(JSON.stringify({ ok, back, errors: out!.pending.map((p) => p.error) }));
process.exit(0);
