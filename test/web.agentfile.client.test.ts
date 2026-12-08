import { afterEach, describe, expect, test } from "bun:test";
import { exportAgentFile, exportNotice, runExport, installAgentFile, previewAgentFile } from "../src/web/lib/agentfile.client.ts";
import type { Notice } from "../src/web/lib/agent.write.ts";
import { ApiWriteError, resetSession } from "../src/web/lib/api.write.ts";
import { hiredLabel } from "../src/web/lib/agents.owner.ts";

type Call = { url: string; init?: RequestInit };
const realFetch = globalThis.fetch;
const g = globalThis as unknown as { document?: unknown };
const realDocument = g.document;
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;
afterEach(() => {
  globalThis.fetch = realFetch;
  g.document = realDocument;
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
  resetSession();
});
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
const mock = (handler: (c: Call) => Response) => {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => { const c = { url, init }; calls.push(c); return url === "/api/session" ? json({ write: true, token: "tok" }) : handler(c); }) as unknown as typeof fetch;
  return calls;
};
const hdr = (c: Call, k: string) => (c.init?.headers as Record<string, string>)[k];

describe("install calls", () => {
  test("preview is a dryRun POST with the text and the page token; the plan is unwrapped", async () => {
    const calls = mock(() => json({ plan: { kind: "file-hire", name: "shot", signed: null } }));
    expect(await previewAgentFile("TEXT", "e1")).toEqual({ kind: "file-hire", name: "shot", signed: null });
    const c = calls[1]!;
    expect(c.url).toBe("/api/agent-file/install");
    expect(JSON.parse(c.init!.body as string)).toEqual({ text: "TEXT", dryRun: true });
    expect(hdr(c, "X-CM-Token")).toBe("tok");
  });
  test("install sends the consent choices with If-Match, and a refusal keeps its message and code", async () => {
    const calls = mock((c) => (JSON.parse(c.init!.body as string).acceptCode ? json({ name: "shot", kind: "file-hire", applied: 1, etag: "e2", backed_up: false }, 201) : json({ error: "carries code", code: "needs-consent" }, 409)));
    const err = await installAgentFile("T", {}, "e1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiWriteError);
    expect(err).toMatchObject({ status: 409, serverMessage: "carries code", code: "needs-consent" });
    expect((await installAgentFile("T", { acceptCode: true, divisions: ["d1"] }, "e1")).name).toBe("shot");
    expect(hdr(calls.at(-1)!, "If-Match")).toBe("e1");
    expect(JSON.parse(calls.at(-1)!.init!.body as string)).toEqual({ text: "T", acceptCode: true, divisions: ["d1"] });
  });
});

describe("export", () => {
  function browser() {
    const saved: { href?: string; download?: string; blob?: Blob }[] = [];
    URL.createObjectURL = (b: Blob | MediaSource) => { saved.push({ blob: b as Blob }); return "blob:x"; };
    URL.revokeObjectURL = () => {};
    g.document = { createElement: () => { const a = { href: "", download: "", click: () => { saved.at(-1)!.href = a.href; saved.at(-1)!.download = a.download; } }; return a; } };
    return saved;
  }

  test("downloads an octet-stream Blob named <name>.agent with the page token, and returns the note", async () => {
    const saved = browser();
    const calls = mock(() => new Response("FILE", { headers: { "x-agent-note": encodeURIComponent("Your edits to shot are left out: v1.") } }));
    expect(await exportAgentFile("shot")).toEqual({ where: { downloaded: true }, note: "Your edits to shot are left out: v1." });
    expect(calls[1]!.url).toBe("/api/agents/shot/export");
    expect(hdr(calls[1]!, "X-CM-Token")).toBe("tok");
    expect(saved[0]!.blob!.type).toBe("application/octet-stream");
    expect(await saved[0]!.blob!.text()).toBe("FILE");
    expect(saved[0]!.download).toBe("shot.agent");
  });
  test("without a note it resolves with none; a refusal throws the server's message", async () => {
    browser();
    mock(() => new Response("F"));
    expect(await exportAgentFile("a")).toEqual({ where: { downloaded: true } });
    mock(() => json({ error: "cannot export \"a\": it holds something that must not leave this machine", code: "export-scrub" }, 400));
    expect(await exportAgentFile("a").catch((e: unknown) => e)).toMatchObject({ status: 400, code: "export-scrub", serverMessage: expect.stringContaining("must not leave this machine") });
  });
});

describe("export inside the app", () => {
  const install = (postMessage: (m: unknown) => Promise<unknown>) => { (globalThis as { webkit?: unknown }).webkit = { messageHandlers: { cmWorkspace: { postMessage } } }; };
  afterEach(() => { delete (globalThis as { webkit?: unknown }).webkit; });

  test("sends the text to saveAgentFile, downloads nothing, and returns the saved path", async () => {
    const sent: unknown[] = [];
    install(async (m) => (sent.push(m), { path: "/Users/me/Downloads/shot.agent", shown: "~/Downloads/shot.agent" }));
    mock(() => new Response("{\"a\":1}"));
    g.document = { createElement: () => { throw new Error("must not download"); } };
    expect(await exportAgentFile("shot")).toEqual({ where: { path: "/Users/me/Downloads/shot.agent", shown: "~/Downloads/shot.agent" } });
    expect(sent).toEqual([{ type: "saveAgentFile", name: "shot", text: "{\"a\":1}" }]);
  });
  test("a cancelled panel is reported as cancelled; an app error is thrown with context", async () => {
    mock(() => new Response("F"));
    install(async () => ({ cancelled: true }));
    expect(await exportAgentFile("shot")).toEqual({ where: { cancelled: true } });
    install(async () => { throw new Error("could not write shot.agent: denied"); });
    expect(await exportAgentFile("shot").catch((e: Error) => e.message)).toBe("could not save shot.agent: could not write shot.agent: denied");
  });
});

describe("exportNotice", () => {
  test("app: names the shortened path and offers Show in Finder, revealing only the saved path", async () => {
    const sent: unknown[] = [];
    (globalThis as { webkit?: unknown }).webkit = { messageHandlers: { cmWorkspace: { postMessage: async (m: unknown) => void sent.push(m) } } };
    const n = exportNotice("shot", { where: { path: "/Users/me/Downloads/shot.agent", shown: "~/Downloads/shot.agent" } }, () => {})!;
    expect(n.text).toBe("Saved shot.agent to ~/Downloads/shot.agent.");
    expect(n.tone).toBe("success");
    expect(n.action!.label).toBe("Show in Finder");
    n.action!.run();
    expect(sent).toEqual([{ type: "revealInFinder", path: "/Users/me/Downloads/shot.agent" }]);
    delete (globalThis as { webkit?: unknown }).webkit;
  });
  test("cancelled: no notice; browser: says Downloads folder; the server note is appended", () => {
    expect(exportNotice("shot", { where: { cancelled: true } }, () => {})).toBeNull();
    const b = exportNotice("shot", { where: { downloaded: true }, note: "Edits left out." }, () => {})!;
    expect(b.text).toBe("Downloaded shot.agent to your browser's Downloads folder. Edits left out.");
    expect(b.tone).toBe("info");
    expect(b.action).toBeUndefined();
  });
});

describe("runExport (what the agent menu runs)", () => {
  const installBridge = (postMessage: (m: unknown) => Promise<unknown>) => { (globalThis as { webkit?: unknown }).webkit = { messageHandlers: { cmWorkspace: { postMessage } } }; };
  afterEach(() => { delete (globalThis as { webkit?: unknown }).webkit; });
  const run = async () => { const seen: Notice[] = []; await runExport("shot", (n) => seen.push(n)); return seen; };

  test("cancel: no notice", async () => {
    mock(() => new Response("F"));
    installBridge(async () => ({ cancelled: true }));
    expect(await run()).toEqual([]);
  });
  test("an error: one danger notice with the reason; an older app gets the update hint", async () => {
    mock(() => new Response("F"));
    installBridge(async () => { throw new Error("disk full"); });
    expect(await run()).toEqual([{ tone: "danger", text: "could not save shot.agent: disk full" }]);
    installBridge(async () => { throw new Error("unsupported message"); });
    expect((await run())[0]).toEqual({ tone: "danger", text: "This version of the app can't save files. Update claude-manager (app menu > Check for Updates…) or export from a browser." });
  });
  test("success: the saved path with Show in Finder; a failed reveal is a danger notice", async () => {
    mock(() => new Response("F"));
    let fail = false;
    installBridge(async (m) => { if ((m as { type: string }).type === "revealInFinder") { if (fail) throw new Error("refused"); return {}; } return { path: "/h/Downloads/shot.agent", shown: "~/Downloads/shot.agent" }; });
    const seen = await run();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ tone: "success", text: "Saved shot.agent to ~/Downloads/shot.agent.", action: { label: "Show in Finder" } });
    fail = true;
    seen[0]!.action!.run();
    await new Promise((r) => setTimeout(r, 0));
    expect(seen[1]).toEqual({ tone: "danger", text: "Could not show shot.agent in Finder: refused" });
  });
});

test("an agent installed from a file is labelled by what it is, not by its internal ref", () => {
  const from = (source: "file" | "market", ref: string) => ({ hired_from: { source, ref, hired_at: "x" } });
  expect(hiredLabel(from("file", "agent-file:shot"))).toBe("From a file");
  expect(hiredLabel(from("file", "/h/.claude/agents/mine.md"))).toBe("Hired from mine");
});
