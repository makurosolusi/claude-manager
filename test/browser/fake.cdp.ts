// A tiny CDP browser endpoint for tests: answers setDiscoverTargets/attachToTarget/Page.enable like Chrome and lets a test
// create targets (with an opener), open or close a JS dialog, open a file chooser or navigate on an attached page.
export type FakeTarget = { targetId: string; type: string; openerId?: string; url?: string };

export type FakeCdp = {
  url: string; // ws://127.0.0.1:<port>/devtools/browser/FAKE
  received: { method: string; params: Record<string, any>; sessionId?: string }[];
  createTarget(t: FakeTarget): void; // Target.targetCreated, announced to the connected client
  dialogOpen(targetId: string, d: { type: string; message: string; defaultPrompt?: string }): void;
  dialogClose(targetId: string): void;
  chooserOpen(targetId: string, backendNodeId: number, mode?: "selectSingle" | "selectMultiple"): void; // Page.fileChooserOpened
  navigate(targetId: string, parentId?: string): void; // Page.frameNavigated (main frame unless parentId)
  destroyTarget(targetId: string): void; // Target.targetDestroyed
  /** The error Chrome gives the next DOM.setFileInputFiles (one time). */
  failSetFiles(message: string): void;
  sendRaw(text: string): void; // a message as is (cap and bad-JSON tests)
  clients(): number;
  stop(): void;
};

/** Starts the fake; `initial` targets are announced on setDiscoverTargets, before its answer, as Chrome does. */
export function startFakeCdp(initial: FakeTarget[] = []): FakeCdp {
  const sockets = new Set<{ send(m: string): unknown }>();
  const received: FakeCdp["received"] = [];
  let setFilesError: string | null = null;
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
        if (m.method === "DOM.setFileInputFiles" && setFilesError !== null) {
          ws.send(JSON.stringify({ id: m.id, error: { code: -32000, message: setFilesError } }));
          setFilesError = null;
          return;
        }
        const result = m.method === "Target.attachToTarget" ? { sessionId: `S-${m.params.targetId}` } : m.method === "DOM.getDocument" ? { root: { nodeId: 1, backendNodeId: 1 } } : {};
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
    chooserOpen: (targetId, backendNodeId, mode = "selectSingle") => all(JSON.stringify({ method: "Page.fileChooserOpened", sessionId: `S-${targetId}`, params: { frameId: "F", mode, backendNodeId } })),
    navigate: (targetId, parentId) => all(JSON.stringify({ method: "Page.frameNavigated", sessionId: `S-${targetId}`, params: { frame: { id: "F", url: "http://x/next", ...(parentId ? { parentId } : {}) }, type: "Navigation" } })),
    destroyTarget: (targetId) => all(JSON.stringify({ method: "Target.targetDestroyed", params: { targetId } })),
    failSetFiles: (message) => void (setFilesError = message),
    sendRaw: (text) => all(text),
    clients: () => sockets.size,
    stop: () => void server.stop(true),
  };
}
