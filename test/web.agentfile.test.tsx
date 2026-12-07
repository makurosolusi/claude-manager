import { afterEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { MarketHirePreview } from "../src/market/market.hire.ts";
import type { UpdatePreview } from "../src/market/market.update.ts";
import { AgentFileBody } from "../src/web/components/agentfile.body.tsx";
import type { PlanView } from "../src/web/lib/agentfile.client.ts";
import { AGENT_FILE_MAX_BYTES, handleDrop, installAgentFileListeners, offerAgentFile, onAgentFileOffer, MANY_FILES, pullNativeAgentFiles, readAgentFile, TOO_BIG, unhandledDrop, type AgentFileOffer } from "../src/web/lib/agentfile.drop.ts";
import {
  blockReason, carriesCode, confirmLabelOf, doneText, installChoice, NO_CHOICES, titleOf, UNVERIFIED, UNVERIFIED_CODE, versionText, type Choices,
} from "../src/web/lib/agentfile.plan.ts";
import { takeAgentFiles } from "../src/web/lib/native.bridge.ts";

const noop = () => {};
const code = { files: [{ path: "scripts/shot.mjs", size: 30, mode: "0755" }, { path: "SKILL.md", size: 60, mode: "0644" }], totalBytes: 90 };
const tools = [{ name: "Read", risk: "normal" as const }, { name: "Bash", risk: "high" as const }];
const hire = { name: "shot", source: "file" as const, ref: "agent-file:shot", tier: "work" as const, description: "d", tools, dropped: [], droppedTools: [], promptWords: 4 };
const update = (o: Partial<UpdatePreview> = {}): UpdatePreview => ({
  name: "shot", from: "2026-12-03T10:00:00.000Z", to: "2026-12-07T10:00:00.000Z", edited: false, tools: tools, toolsAdded: [], dropped: [], droppedTools: [], prompt: { current: "a\n", next: "b\n" }, ...o,
});
const signed = { market: "Acme Market", url: "https://m.example", id: "acme/shot", version: "1.0.0" };
const plan = (o: Partial<PlanView> & Pick<PlanView, "kind">): PlanView => ({ name: "shot", signed: null, ...o });
const withCode = plan({ kind: "file-hire", preview: { ...hire, code } });
const noCode = plan({ kind: "file-hire", preview: hire });
const body = (p: PlanView, c: Choices = NO_CHOICES) => renderToStaticMarkup(<AgentFileBody plan={p} choices={c} onChoices={noop} divisions={[]} />);

describe("the dialog body, per kind", () => {
  test("an unsigned file with code shows the red banner, the files and an unticked consent box", () => {
    const html = body(withCode);
    expect(html).toContain(UNVERIFIED_CODE);
    expect(html).toContain("This file was not reviewed by any market.");
    expect(html).toMatch(/role="alert"[^>]*text-tone-danger-fg/);
    expect(html).toContain("scripts/shot.mjs");
    expect(html).toContain("I&#x27;ve reviewed the code and want to install it");
    expect(html).not.toContain('checked=""');
    expect(html).toContain("Add to team");
    expect(html).toContain("Bash");
  });
  test("an unsigned file without code is called unverified but not red, and has no consent box", () => {
    const html = body(noCode);
    expect(html).toContain(UNVERIFIED);
    expect(html).not.toContain(UNVERIFIED_CODE);
    expect(html).not.toContain("Code consent");
  });
  test("missing skills are named, and the banner starts with Unverified", () => {
    const html = body({ ...noCode, needsSkills: ["helper-skill"] });
    expect(html).toContain("Needs skills you don&#x27;t have: helper-skill");
    expect(html).toContain("Unverified.");
  });
  test("a signed hire names the market and its signature check", () => {
    const preview: MarketHirePreview = { ...hire, source: "market", market: { name: "Acme Market", id: "acme/shot", version: "1.0.0", sha256: "x", size: 1, stale: false } };
    const html = body(plan({ kind: "market-hire", signed, preview }));
    expect(html).toContain("Signed by");
    expect(html).toContain("Acme Market");
    expect(html).toContain("signature checked");
    expect(html).not.toContain("not reviewed by any market");
  });
  test("a name clash hint is shown", () => {
    expect(body({ ...noCode, name: "shot-2", hint: "Another agent named shot exists (your own). This one will be installed as shot-2." })).toContain("This one will be installed as shot-2.");
  });
  test("same and conflict show their message as an alert and nothing to confirm", () => {
    const same = plan({ kind: "same", message: "shot is already installed (same content)." });
    const conflict = plan({ kind: "conflict", message: "This file claims the version you have, but its content differs." });
    expect(body(same)).toContain("shot is already installed (same content).");
    expect(body(conflict)).toContain("claims the version you have");
    for (const p of [same, conflict]) expect(blockReason(p, NO_CHOICES)).toBe("Nothing to install.");
    expect(titleOf(same)).toBe("shot is already installed");
    expect(titleOf(conflict)).toBe("Can't install this file");
  });
  test("an update shows dates for an unsigned file, the prompt diff and Keep mine / Take update for an edited copy", () => {
    const html = body(plan({ kind: "file-update", preview: update({ edited: true }) }));
    expect(html).toContain("3 Dec 2026 to 7 Dec 2026");
    expect(html).toContain("Prompt changes");
    expect(html).toContain("Keep mine");
    expect(html).toContain("Take update");
    expect(html).not.toContain("vundefined");
  });
  test("a signed update keeps the vX.Y.Z wording and says who signed it", () => {
    const html = body(plan({ kind: "market-update", signed, preview: update({ from: "1.0.0", to: "1.1.0" }) }));
    expect(html).toContain("v1.0.0 to v1.1.0");
    expect(html).toContain("Signed by");
  });
  test("an update that adds tools or changes code asks for each tick; an unsigned one with code is red", () => {
    const p = plan({ kind: "file-update", preview: update({ toolsAdded: ["Bash"], code, codeChanged: { added: ["scripts/new.sh"], removed: [], changed: [] }, codeConsent: true }) });
    const html = body(p);
    expect(html).toContain("This version adds tools: Bash");
    expect(html).toContain("I&#x27;ve reviewed the code changes and want to update");
    expect(html).toContain(UNVERIFIED_CODE);
  });
  test("a downgrade shows the older-file message and its own tick", () => {
    const html = body(plan({ kind: "downgrade", message: "This file is older than your copy. Install the older version?", preview: update() }));
    expect(html).toContain("This file is older than your copy. Install the older version?");
    expect(html).toContain("Install the older version</label>");
  });
});

describe("what Confirm needs and sends", () => {
  const ok = (o: Partial<Choices> = {}): Choices => ({ ...NO_CHOICES, ...o });
  test("a hire with code needs the tick, and only then sends acceptCode (plus the ticked teams)", () => {
    expect(carriesCode(withCode)).toBe(true);
    expect(carriesCode(noCode)).toBe(false);
    expect(blockReason(withCode, NO_CHOICES)).toContain("reviewed the code");
    expect(blockReason(withCode, ok({ codeOk: true }))).toBeNull();
    expect(installChoice(withCode, ok())).toEqual({});
    expect(installChoice(withCode, ok({ codeOk: true, picked: ["d1"] }))).toEqual({ divisions: ["d1"], acceptCode: true });
    expect(blockReason(noCode, NO_CHOICES)).toBeNull();
    expect(installChoice(noCode, ok({ codeOk: true }))).toEqual({});
  });
  test("an edited copy needs keep or take, new tools and code changes need their ticks, a downgrade needs allowDowngrade", () => {
    const p = plan({ kind: "downgrade", preview: update({ edited: true, toolsAdded: ["Bash"], code, codeConsent: true, codeChanged: { added: [], removed: [], changed: ["a"] } }) });
    expect(blockReason(p, NO_CHOICES)).toContain("older version");
    const steps: [Partial<Choices>, string][] = [[{ downgradeOk: true }, "Keep mine"], [{ action: "take" }, "new tools"], [{ accept: true }, "code changes"]];
    let c = NO_CHOICES;
    for (const [patch, text] of steps) {
      c = { ...c, ...patch };
      expect(blockReason(p, c)).toContain(text);
    }
    c = { ...c, codeOk: true };
    expect(blockReason(p, c)).toBeNull();
    expect(installChoice(p, c)).toEqual({ action: "take", acceptNewTools: true, acceptCodeChange: true, allowDowngrade: true });
  });
  test("labels and titles follow the kind", () => {
    expect(titleOf(noCode)).toBe("Install shot?");
    expect(titleOf(plan({ kind: "market-update", preview: update() }))).toBe("Update shot?");
    expect(titleOf(plan({ kind: "downgrade", preview: update() }))).toBe("Install an older shot?");
    expect(confirmLabelOf(noCode, ok({ picked: ["d"] }))).toBe("Install and add to team");
    expect(confirmLabelOf(plan({ kind: "file-update", preview: update() }), NO_CHOICES)).toBe("Apply update");
  });
  test("version text: dates for unsigned, v-prefixed for signed", () => {
    expect(versionText({ signed: null }, "2026-12-07T10:00:00.000Z")).toBe("7 Dec 2026");
    expect(versionText({ signed: null }, "unknown")).toBe("unknown");
    expect(versionText({ signed }, "1.2.0")).toBe("v1.2.0");
  });
  test("the done line names backups", () => {
    expect(doneText(noCode, { name: "shot", backed_up: false }, [])).toContain("under Available");
    expect(doneText(noCode, { name: "shot", backed_up: false }, ["d"])).toContain("on your team");
    expect(doneText(plan({ kind: "file-update", preview: update() }), { name: "shot", backed_up: true, skill_backup: "/b/shot" }, [])).toContain("backed up to /b/shot");
  });
});

describe("the drop guard", () => {
  const file = (size = 10, text = "{}") => ({ name: "a.agent", size, text: async () => text }) as unknown as File;
  const drop = (o: { files?: File[]; types?: string[]; prevented?: boolean } = {}) => {
    const state = { prevented: false };
    const e = {
      defaultPrevented: o.prevented ?? false, preventDefault: () => { state.prevented = true; },
      dataTransfer: { types: o.types ?? ["Files"], files: o.files ?? [] },
    } as unknown as DragEvent;
    return { e, state };
  };
  const run = async (e: DragEvent) => {
    const offers: AgentFileOffer[] = [];
    await handleDrop(e, (o) => offers.push(o));
    return offers;
  };

  test("acts only on a drop nobody handled that carries files", () => {
    expect(unhandledDrop(drop({ files: [file()], prevented: true }).e)).toBeUndefined();
    expect(unhandledDrop(drop({ files: [], types: ["text/plain"] }).e)).toBeUndefined();
    expect(unhandledDrop(drop({ files: [file()] }).e)).toHaveLength(1);
  });
  test("a drop another zone handled (Workspace upload) is left alone", async () => {
    const { e, state } = drop({ files: [file()], prevented: true });
    expect(await run(e)).toEqual([]);
    expect(state.prevented).toBe(false);
  });
  test("exactly one file is read and offered, and the drop is swallowed so the browser does not open it", async () => {
    const { e, state } = drop({ files: [file(10, '{"format":1}')] });
    expect(await run(e)).toEqual([{ name: "a.agent", text: '{"format":1}' }]);
    expect(state.prevented).toBe(true);
  });
  test("several files are explained, not installed", async () => {
    const { e, state } = drop({ files: [file(), file()] });
    expect(await run(e)).toEqual([{ name: "files", error: MANY_FILES }]);
    expect(state.prevented).toBe(true);
  });
  test("a file over 4 MiB is refused before it is read", async () => {
    let read = false;
    const big = { name: "big.agent", size: AGENT_FILE_MAX_BYTES + 1, text: async () => { read = true; return ""; } } as unknown as File;
    expect(await run(drop({ files: [big] }).e)).toEqual([{ name: "big.agent", error: TOO_BIG }]);
    expect(read).toBe(false);
    expect(TOO_BIG).toBe("Agent files are at most 4 MiB.");
    expect(await readAgentFile(file(AGENT_FILE_MAX_BYTES))).toMatchObject({ text: "{}" });
  });
  test("a file that cannot be read becomes an error offer, not a throw", async () => {
    const bad = { name: "x.agent", size: 1, text: async () => { throw new Error("denied"); } } as unknown as File;
    expect(await readAgentFile(bad)).toEqual({ name: "x.agent", error: "Could not read x.agent: denied" });
  });
});

describe("the macOS bridge", () => {
  const g = globalThis as { webkit?: unknown };
  afterEach(() => { delete g.webkit; });
  const bridge = (reply: unknown, sent: unknown[] = []) => { g.webkit = { messageHandlers: { cmWorkspace: { postMessage: async (m: unknown) => { sent.push(m); if (reply instanceof Error) throw reply; return reply; } } } }; return sent; };

  test("takeAgentFiles asks with the takeAgentFiles message and keeps only well-formed files", async () => {
    const sent = bridge({ files: [{ name: "a.agent", text: "{}" }, { name: 1, text: "x" }, null, { name: "b.agent" }] });
    expect(await takeAgentFiles()).toEqual([{ name: "a.agent", text: "{}" }]);
    expect(sent).toEqual([{ type: "takeAgentFiles" }]);
  });
  test("outside the app, or when the app fails or answers nonsense, there is nothing to take", async () => {
    expect(await takeAgentFiles()).toEqual([]);
    bridge({ files: "no" });
    expect(await takeAgentFiles()).toEqual([]);
    const warn = console.warn;
    console.warn = noop;
    try {
      bridge(new Error("gone"));
      expect(await takeAgentFiles()).toEqual([]);
    } finally { console.warn = warn; }
  });
  test("a pull offers every queued file", async () => {
    bridge({ files: [{ name: "a.agent", text: "1" }, { name: "b.agent", text: "2" }] });
    const offers: AgentFileOffer[] = [];
    await pullNativeAgentFiles((o) => offers.push(o));
    expect(offers.map((o) => o.name)).toEqual(["a.agent", "b.agent"]);
  });
});

describe("window listeners", () => {
  const g = globalThis as { window?: unknown };
  const realWindow = g.window;
  afterEach(() => { g.window = realWindow; });
  const dragEvent = (type: string, file: File) => Object.assign(new Event(type, { cancelable: true }), { dataTransfer: { types: ["Files"], files: [file] } });
  const agentFile = () => ({ name: "a.agent", size: 2, text: async () => "{}" }) as unknown as File;
  const settle = () => new Promise((r) => setTimeout(r, 0));

  test("a zone that adds its drop listener after ours (the Workspace composer) still wins, because ours moves to the end on dragenter", async () => {
    const win = new EventTarget();
    g.window = win;
    const offers: AgentFileOffer[] = [];
    const stopOffers = onAgentFileOffer((o) => offers.push(o));
    const stop = installAgentFileListeners();
    win.addEventListener("drop", (e) => e.preventDefault()); // the composer, mounted later
    win.dispatchEvent(dragEvent("dragenter", agentFile()));
    win.dispatchEvent(dragEvent("drop", agentFile()));
    await settle();
    expect(offers).toEqual([]);
    stop();
    stopOffers();
  });
  test("a drop nobody else takes is offered once; after stop it is ignored", async () => {
    const win = new EventTarget();
    g.window = win;
    const offers: AgentFileOffer[] = [];
    const stopOffers = onAgentFileOffer((o) => offers.push(o));
    const stop = installAgentFileListeners();
    win.dispatchEvent(dragEvent("dragenter", agentFile()));
    win.dispatchEvent(dragEvent("dragenter", agentFile()));
    const over = dragEvent("dragover", agentFile());
    win.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    win.dispatchEvent(dragEvent("drop", agentFile()));
    await settle();
    expect(offers).toEqual([{ name: "a.agent", text: "{}" }]);
    stop();
    win.dispatchEvent(dragEvent("drop", agentFile()));
    await settle();
    expect(offers).toHaveLength(1);
    stopOffers();
  });
  test("an offer reaches the host listener", () => {
    const win = new EventTarget();
    g.window = win;
    const seen: AgentFileOffer[] = [];
    const stop = onAgentFileOffer((o) => seen.push(o));
    offerAgentFile({ name: "x", error: "no" });
    stop();
    offerAgentFile({ name: "y", error: "no" });
    expect(seen).toEqual([{ name: "x", error: "no" }]);
  });
  test("the cold-start pull happens when the listeners start", async () => {
    const win = new EventTarget();
    g.window = win;
    (globalThis as { webkit?: unknown }).webkit = { messageHandlers: { cmWorkspace: { postMessage: async () => ({ files: [{ name: "c.agent", text: "1" }] }) } } };
    const offers: AgentFileOffer[] = [];
    const stopOffers = onAgentFileOffer((o) => offers.push(o));
    const stop = installAgentFileListeners();
    await settle();
    expect(offers).toEqual([{ name: "c.agent", text: "1" }]);
    win.dispatchEvent(new Event("cm-agent-files"));
    await settle();
    expect(offers).toHaveLength(2);
    stop();
    stopOffers();
    delete (globalThis as { webkit?: unknown }).webkit;
  });
});
