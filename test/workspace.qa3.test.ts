import { describe, expect, test } from "bun:test";

// Browser QA of Workspace phase 1 (terminal tab). Each test fails today on purpose; see the comment on it.

describe("QA: a shell exit must not blank the page", () => {
  // Found in Chromium: after a shell exited, the whole dashboard turned white ("Cannot read properties of undefined (reading
  // 'items')") and stayed white on every reload, because the server replays sh.exit on subscribe. The hook dispatches
  // `{ type: "exit", ...f }` (workspace.shells.ts:73) and the frame's own `type: "sh.exit"` overwrites the action type, so the
  // reducer matches no case and returns undefined. Runs the real hook in a child process with a minimal React stand-in, so
  // the mock cannot leak into other test files.
  test("the sh.exit frame marks the shell exited and leaves a valid state", async () => {
    const script = `
      import { mock } from "bun:test";
      let state, reducer, effects = [];
      const real = (await import("react")).default;
      mock.module("react", () => ({
        ...real,
        useReducer: (r, init, mk) => { reducer = r; state ??= mk ? mk(init) : init; return [state, (a) => { state = r(state, a); }]; },
        useCallback: (f) => f, useRef: (v) => ({ current: v }), useEffect: (f) => { effects.push(f); },
      }));
      const { useShells, reduceShells } = await import(${JSON.stringify(new URL("../src/web/lib/workspace.shells.ts", import.meta.url).pathname)});
      const handlers = {};
      const socket = { on: (n, f) => ((handlers[n] = f), () => {}), shSubscribe() {}, shUnsubscribe() {}, fsSubscribe() {}, fsUnsubscribe() {}, shSend() {} };
      globalThis.fetch = async () => new Response(JSON.stringify({ items: [] }));
      useShells(socket, "root", true, false);
      for (const f of effects) f();
      state = reduceShells(state, { type: "list", items: [{ id: "a", root: "root", title: "a", command: null, startedAt: "t", state: "running", ports: [] }] });
      handlers["sh.exit"]({ type: "sh.exit", id: "a", code: 3, signal: null }); // the frame as the server sends it
      console.log(JSON.stringify(state ?? null));
    `;
    const p = Bun.spawn(["bun", "-e", script], { stdout: "pipe", stderr: "inherit" });
    const out = (await new Response(p.stdout).text()).trim().split("\n").at(-1)!;
    expect(JSON.parse(out)?.items?.[0]).toMatchObject({ state: "exited", exit: { code: 3 } });
  });
});
