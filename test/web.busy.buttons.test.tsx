import { describe, expect, test } from "bun:test";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { FileView, PluginsView } from "../src/server/claude.types.ts";
import { MarketplaceList } from "../src/web/components/claude.marketplaces.tsx";
import { MdCard } from "../src/web/components/claude.md.card.tsx";
import { ConfirmDialog } from "../src/web/components/confirm.dialog.tsx";
import { DeleteForm } from "../src/web/components/division.delete.tsx";
import { HostDownPanel } from "../src/web/components/managers.states.tsx";
import { ScreenshotToolbar } from "../src/web/components/screenshot.toolbar.tsx";
import { WhatsnewBody } from "../src/web/pages/whatsnew.page.tsx";
import type { Release, WhatsnewView } from "../src/whatsnew/whatsnew.types.ts";

const noop = () => {};
const release = { version: "1.0.0", date: "2026-12-14", items: [] } as unknown as Release;
const view = { version: "1.0.0", unread: 3, total: 2, releases: [release], seen: { version: "0.9.0", unreleasedIds: [], toastFor: null, marked: true } } as unknown as WhatsnewView;
const whatsnew = (busy: "mark" | "older" | null) => (
  <WhatsnewBody view={view} older={[]} q="" cats={new Set()} busy={busy} onQuery={noop} onToggle={noop} onMarkAll={noop} onOlder={noop} onCloseError={noop} />
);

const CASES: [string, string, (busy: boolean) => ReactElement][] = [
  ["confirm dialog", "run", (busy) => <ConfirmDialog open title="Stop it?" body="It stops now." confirmLabel="Stop" busy={busy} onConfirm={noop} onCancel={noop} />],
  ["host down panel", "run", (busy) => <HostDownPanel cause="gone" canWrite busy={busy} onStart={noop} />],
  ["screenshot toolbar", "send", (busy) => (
    <ScreenshotToolbar tool="select" onTool={noop} color="red" onColor={noop} size="m" onSize={noop} canUndo={false} canRedo={false} onUndo={noop} onRedo={noop}
      ratio={null} onRatio={noop} crop={null} onRemoveCrop={noop} busy={busy} error={null} onCancel={noop} copied={false} onCopy={noop} onDownload={noop} onSend={noop} />
  )],
  ["delete division", "tool", (busy) => <DeleteForm name="Design" fromPack={undefined} busy={busy} onCancel={noop} onConfirm={noop} />],
  ["mark all as seen", "write", (busy) => whatsnew(busy ? "mark" : null)],
  ["show older", "look", (busy) => whatsnew(busy ? "older" : null)],
  ["save file", "write", (busy) => <MdCard file={{ text: "a" } as FileView} text="b" canEdit busy={busy} kept={false} onText={noop} onSave={noop} onDiscard={noop} />],
  ["update marketplace", "tool", (busy) => <MarketplaceList marketplaces={[{ name: "m" }] as PluginsView["marketplaces"]} readOnly={false} locked={busy} pending={busy ? "marketplace:m" : null} onUpdate={noop} />],
];

describe("a button that swaps its words while it works also shows the moving mark", () => {
  test.each(CASES)("%s", (_name, act, render) => {
    expect(renderToStaticMarkup(render(false))).not.toContain("data-act=");
    const busy = renderToStaticMarkup(render(true));
    expect(busy.match(/data-act="[a-z]+"/g)).toEqual([`data-act="${act}"`]);
  });
});
