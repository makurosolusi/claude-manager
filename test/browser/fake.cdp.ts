// A tiny CDP browser endpoint for tests: answers setDiscoverTargets/attachToTarget/Page.enable like Chrome and lets a test
// create targets (with an opener) and open or close a JS dialog on an attached page.
export type FakeTarget = { targetId: string; type: string; openerId?: string; url?: string };

export type FakeCdp = {
  url: string; // ws://127.0.0.1:<port>/devtools/browser/FAKE
  received: { method: string; params: Record<string, any>; sessionId?: string }[];
  createTarget(t: FakeTarget): void; // Target.targetCreated, announced to the connected client
  dialogOpen(targetId: string, d: { type: string; message: string; defaultPrompt?: string }): void;
  dialogClose(targetId: string): void;
  sendRaw(text: string): void; // a message as is (cap and bad-JSON tests)
  clients(): number;
  stop(): void;
};

/** Starts the fake; `initial` targets are announced on setDiscoverTargets, before its answer, as Chrome does. */
export function startFakeCdp(initial: FakeTarget[] = []): FakeCdp {
  const sockets = new Set<{ send(m: string): unknown }>();
  const received: FakeCdp["received"] = [];
  const created = (t: FakeTarget) => JSON.stringify({ method: "Target.targetCreated", params: { targetInfo: { url: "", attached: false, canAccessOpener: false, ...t } } });
  const all = (m: string) => { for (const s of sockets) s.send(m); };
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response("cdp", { status: 426 })),
    websocket: {
      open: (ws) => void sockets.add(ws),
      close: (ws) => void sockets.delete(ws),
      message(ws, raw) {
        const m = JSON.parse(String(raw)) as { id: number; method: string; params: Record<string, any>; sessionId?: string };
        received.push({ method: m.method, params: m.params, sessionId: m.sessionId });
        if (m.method === "Target.setDiscoverTargets") for (const t of initial) ws.send(created(t));
        const result = m.method === "Target.attachToTarget" ? { sessionId: `S-${m.params.targetId}` } : {};
        ws.send(JSON.stringify({ id: m.id, result }));
      },
    },
  });
  return {
    url: `ws://127.0.0.1:${server.port}/devtools/browser/FAKE`,
    received,
    createTarget: (t) => all(created(t)),
    dialogOpen: (targetId, d) => all(JSON.stringify({ method: "Page.javascriptDialogOpening", sessionId: `S-${targetId}`, params: { url: "http://x/", hasBrowserHandler: false, ...d } })),
    dialogClose: (targetId) => all(JSON.stringify({ method: "Page.javascriptDialogClosed", sessionId: `S-${targetId}`, params: { result: true, userInput: "" } })),
    sendRaw: (text) => all(text),
    clients: () => sockets.size,
    stop: () => void server.stop(true),
  };
}
