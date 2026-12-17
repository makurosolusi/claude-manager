import { describe, expect, test } from "bun:test";
import { renderToString } from "react-dom/server";
import { WorkspacePanel } from "../src/web/components/workspace.panel.tsx";
import type { PanelController } from "../src/web/lib/workspace.panel.ts";

// test-only fixtures
const ctl = (tab: PanelController["tab"]) => ({ open: true, setOpen() {}, tab, setTab() {}, file: null, setFile() {}, entry: null, openChanges() {}, openFile() {}, toggle() {} }) as unknown as PanelController;
const changes = { entries: [], reload() {} } as never;

describe("WorkspacePanel preview tab", () => {
  test("the preview UI is in the tabpanel, not in the tablist", () => {
    const html = renderToString(<WorkspacePanel ctl={ctl("preview")} rootId="r" changes={changes} onMention={() => {}} onMentionItems={() => {}} onAsk={() => {}} />);
    const list = html.slice(html.indexOf('role="tablist" aria-label="Panel"'), html.indexOf('id="workspace-panel-pane-files"')); // the narrow render has Back to chat, not Close panel
    expect(list).toContain("Browser");
    expect(list).not.toContain("Preview target");
    const pane = html.slice(html.indexOf('id="workspace-panel-pane-preview"'));
    expect(pane).toContain("Preview target");
    expect(pane).toContain("Nothing to preview yet");
  });
});
