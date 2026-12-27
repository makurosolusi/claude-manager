import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { anotherLabel,ManagerExistsDialog, ManagerExistsInline } from "../src/web/components/manager.exists.dialog.tsx";
import { failureOf } from "../src/web/components/managers.failure.tsx";
import { MANAGER_EXISTS } from "../src/managers/manager.live.ts";
import { ManagersApiError } from "../src/web/lib/managers.client.ts";
import { existingActions, startFirstChat, type StartDeps } from "../src/web/lib/workspace.new.start.ts";
import { takeDraft } from "../src/web/lib/workspace.draft.ts";

const EXISTING = { id: "m-live", label: "office · shop" }; // test-only
const refused = () => new ManagersApiError("POST", "/api/managers", 409, "office · shop is already running in this project.", false, false, MANAGER_EXISTS, EXISTING);
const noop = () => {};

describe("the already-running confirm", () => {
  test("appears with an existing manager: its sentence, Open <name>, Start another, Cancel", () => {
    const html = renderToStaticMarkup(<ManagerExistsDialog existing={EXISTING} onOpen={noop} onAnother={noop} onCancel={noop} />);
    expect(html).toContain("office · shop is already running in this project.");
    expect(html).toContain("Open office · shop");
    expect(html).toContain(anotherLabel());
    expect(html).toContain("Cancel");
  });

  test("does not appear without one", () => {
    const html = renderToStaticMarkup(<ManagerExistsDialog existing={null} onOpen={noop} onAnother={noop} onCancel={noop} />);
    expect(html).not.toContain("is already running");
    expect(html).not.toContain(anotherLabel());
  });

  test("inside a form dialog it is asked inline, not as a second dialog", () => {
    const html = renderToStaticMarkup(<ManagerExistsInline existing={EXISTING} onOpen={noop} onAnother={noop} />);
    expect(html).not.toContain("<dialog");
    expect(html).toContain("Open office · shop");
  });

  test("failureOf keeps the live manager of a manager-exists 409", () => {
    expect(failureOf(refused()).existing).toEqual(EXISTING);
    expect(failureOf(new ManagersApiError("POST", "/api/managers", 409, "cap reached")).existing).toBeUndefined();
  });
});

describe("Workspace New chat with a live manager", () => {
  const deps = (starts: boolean[]): StartDeps => ({
    startChat: async (_cwd, _key, confirmNew) => { starts.push(confirmNew === true); if (!confirmNew) throw refused(); return { id: "m-new" } as never; },
    setManagerModel: async () => ({}) as never, setManagerEffort: async () => ({}) as never, setPermissionMode: async () => ({}) as never, send: async () => ({ uuid: "u" }), rename: async () => ({}) as never,
  });
  const msg = { text: "plan it", images: [], mode: null };

  test("the refused start names the live manager and nothing was created", async () => {
    const starts: boolean[] = [];
    const r = await startFirstChat("/p", "manager", msg, deps(starts));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.failure).toMatchObject({ existing: EXISTING, code: MANAGER_EXISTS, started: false });
  });

  test("Open focuses the live manager, starts nothing, and hands it the unsent text and images once", () => {
    const opened: string[] = [];
    const reruns: unknown[] = [];
    const draft = { text: "plan it", images: [{ id: "img1", name: "shot.png" }] };
    existingActions(EXISTING, draft, (id) => opened.push(id), (c) => reruns.push(c)).open();
    expect(opened).toEqual(["m-live"]);
    expect(reruns).toEqual([]);
    expect(takeDraft("m-live")).toEqual(draft);
    expect(takeDraft("m-live")).toBeUndefined();
  });

  test("Start another starts exactly one, with consent", async () => {
    const starts: boolean[] = [];
    const ids: string[] = [];
    const another = existingActions(EXISTING, { text: "plan it", images: [] }, noop, async (confirmNew) => {
      const r = await startFirstChat("/p", "manager", { ...msg, confirmNew }, deps(starts));
      if (r.ok) ids.push(r.id);
    }).another;
    another();
    await Bun.sleep(0);
    expect(starts).toEqual([true]);
    expect(ids).toEqual(["m-new"]);
  });
});
