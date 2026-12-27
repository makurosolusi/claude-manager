import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { renderToString } from "react-dom/server";
import { setCurrentLang } from "../src/lang/lang.ts";
import { HOST_DOWN, isHostDown, ManagersApiError } from "../src/web/lib/managers.client.ts";
import { forgetManagers } from "../src/web/lib/managers.list.shared.ts";
import { plainWhy } from "../src/web/lib/needs.ask.ts";
import { useSessionSmart } from "../src/web/lib/smart.client.ts";
import { useModePick } from "../src/web/components/workspace.active.data.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { sendEffort } from "../src/web/lib/workspace.effort.ts";
import { liveHandlers } from "../src/web/lib/workspace.commands.run.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import type { Done } from "../src/web/lib/workspace.commands.ts";
import { installTinyDom } from "./tiny.dom.helpers.ts";

// T-2054, found in the browser with the host stopped: what a refused command says to the owner.

const realFetch = globalThis.fetch;
const realSocket = globalThis.WebSocket;
let restore = (): void => undefined;
// The model's setter also listens to the budget: a page address, and a socket that never opens.
beforeAll(() => {
  restore = installTinyDom();
  globalThis.WebSocket = class { readyState = 0; send() {} close() {} } as unknown as typeof WebSocket;
});
afterAll(() => { closeManagersSocket(); globalThis.WebSocket = realSocket; restore(); });

let warn: ReturnType<typeof spyOn>;
beforeEach(() => { setCurrentLang("en"); warn = spyOn(console, "warn").mockImplementation(() => {}); });
afterEach(() => { globalThis.fetch = realFetch; resetSession(); forgetManagers(); setCurrentLang("en"); warn.mockRestore(); });

const SOCK = "/home/x/.claude-manager/host/host.sock";
/** The dashboard's answer to every write; reads get a session and an empty list. */
function hostSays(status: number, body: unknown) {
  globalThis.fetch = (async (_url: string, init?: RequestInit) =>
    init?.method === "POST" ? Response.json(body, { status }) : Response.json({ token: "tok", managers: [] })) as unknown as typeof fetch;
}
/** When the host is gone (host.client.ts connectFailed). */
const hostGone = () => hostSays(503, { error: `claude-manager host is not running (${SOCK}): ENOENT` });
const why = (r: Done) => { if (r.ok) throw new Error("the failure was told as done"); return r.why; };

function modePick() {
  let pick!: ReturnType<typeof useModePick>;
  const Probe = () => { pick = useModePick("a", "default"); return null; };
  renderToString(<Probe />);
  return pick;
}
const plan = () => modePick().set("plan");
const rename = () => liveHandlers({
  id: "a", rootId: "r", readOnly: false, central: false, paused: false,
  setModel: async () => ({ ok: true }), setEffort: async () => ({ ok: true }), setPlan: plan, openOverview: () => {},
}).rename!("Toko") as Promise<Done>;

const effort = () => sendEffort("a", "high", true, () => {});
function model() {
  let smart!: ReturnType<typeof useSessionSmart>;
  const Probe = () => { smart = useSessionSmart("a"); return null; };
  renderToString(<Probe />);
  return smart.setModel("haiku");
}

describe("the host is stopped", () => {
  const deeds = [
    ["/effort high", effort, "Effort was not changed", "Effort tidak bisa diubah"], ["/model haiku", model, "Model was not changed", "Model tidak bisa diubah"],
    ["/rename Toko", rename, "Chat was not renamed", "Nama chat tidak diganti"], ["/plan", plan, "Mode was not changed", "Mode tidak diubah"],
  ] as const;
  for (const [name, run, en, id] of deeds) {
    test(`${name}: the reason is in plain words, and the raw one goes to the console`, async () => {
      hostGone();
      expect(why(await run())).toBe(`${en}: the app's background part is not running.`);
      expect(warn.mock.calls.flat().join("\n")).toContain(`${SOCK}): ENOENT`);
      setCurrentLang("id");
      expect(why(await run())).toBe(`${id}: bagian latar aplikasi sedang tidak berjalan.`);
    });

    test(`${name}: works again once the host is back, and another error keeps its words`, async () => {
      hostGone();
      await run();
      hostSays(200, { manager: { id: "a" }, managers: [] });
      expect(await run()).toMatchObject({ ok: true });
      hostSays(409, { error: "The chat is closing" });
      expect(why(await run())).toStartWith(`${en}: The chat is closing`);
    });
  }

  test("a question about an item keeps the whole sentence of its own", () => {
    const e = new ManagersApiError("POST", "/x", 503, `claude-manager host is not running (${SOCK}): ENOENT`, true);
    expect(isHostDown(e)).toBe(true);
    expect(plainWhy(HOST_DOWN)).toBe("The app's background part is not running.");
  });

  test("/plan says that the mode was not changed, as /effort does for effort", async () => {
    hostGone();
    expect(why(await plan())).toMatch(/not changed/i);
  });
});
