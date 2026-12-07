import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { UpdatePreview } from "../src/market/market.update.ts";
import type { DetailResponse } from "../src/server/market.types.ts";
import { ConfirmDialog } from "../src/web/components/confirm.dialog.tsx";
import { codeBlocked, HireCodeConsent, withCodeConsent } from "../src/web/components/market.code.consent.tsx";
import { MarketDetail } from "../src/web/components/market.detail.tsx";
import { MarketUpdateBody } from "../src/web/components/market.hire.dialog.tsx";

const noop = () => {};
const code = { files: [{ path: "scripts/run.sh", size: 2048, mode: "0755" }, { path: "SKILL.md", size: 100, mode: "0644" }], totalBytes: 2148 };
const upd: UpdatePreview = { name: "auditor", from: "1.0.0", to: "1.1.0", edited: true, tools: [], toolsAdded: [], dropped: [], droppedTools: [], prompt: { current: "a", next: "a" },
  code, codeChanged: { added: ["scripts/new.sh"], removed: ["old.py"], changed: ["scripts/run.sh"] }, codeConsent: true, bundleEdited: true };

describe("hire consent", () => {
  test("lists files with an executable mark, the total, the link and an unticked labelled box", () => {
    const html = renderToStaticMarkup(<HireCodeConsent code={code} market="Acme Market" id="acme/auditor" accepted={false} onAccept={noop} />);
    expect(html).toContain("This agent includes code that runs on your computer");
    expect(html).toContain("scripts/run.sh");
    expect(html.match(/executable/g)).toHaveLength(1);
    expect(html).toContain("2.1 KB in total");
    expect(html).toContain("View on the market");
    expect(html).toContain("I&#x27;ve reviewed the code and want to install it");
    expect(html).not.toContain('checked=""');
    expect(html).not.toMatch(/border-l/);
  });
  test("Hire stays disabled until ticked, then the body carries acceptCode", () => {
    expect(codeBlocked(true, false)).toBe(true);
    expect(codeBlocked(true, true)).toBe(false);
    expect(withCodeConsent({ id: "a" }, code, false)).toEqual({ id: "a" });
    expect(withCodeConsent({ id: "a" }, code, true)).toEqual({ id: "a", acceptCode: true });
    const btn = (d: boolean) => renderToStaticMarkup(<ConfirmDialog open title="t" body="b" confirmLabel="Install" confirmDisabled={d} onConfirm={noop} onCancel={noop} />);
    expect(btn(true)).toMatch(/<button[^>]*disabled=""[^>]*>Install/);
    expect(btn(false)).not.toMatch(/<button[^>]*disabled=""[^>]*>Install/);
  });
  test("an agent without code needs no tick and sends no acceptCode", () => {
    expect(codeBlocked(false, false)).toBe(false);
    expect(withCodeConsent({ id: "a" }, undefined, true)).toEqual({ id: "a" });
  });
});

describe("update consent", () => {
  const body = (over: Partial<UpdatePreview> = {}, ok = false) => renderToStaticMarkup(<MarketUpdateBody preview={{ ...upd, ...over }} action={null} onAction={noop} accept={false} onAccept={noop} codeOk={ok} onCodeOk={noop} error={null} />);
  test("shows added, removed and changed files, the warning and an unticked box", () => {
    const html = body();
    for (const s of ["scripts/new.sh", "old.py", "Added (1)", "Removed (1)", "Changed (1)", "runs on your computer", "reviewed the code changes"]) expect(html).toContain(s);
    expect(html).not.toContain('checked=""');
    expect(body({}, true)).toContain('checked=""');
  });
  test("no consent box when codeConsent is false", () => {
    expect(body({ codeConsent: false })).not.toContain("reviewed the code changes");
  });
  test("keep/take copy explains the edited skill folder and the backup", () => {
    const html = body();
    expect(html).toContain("skill folder was edited");
    expect(html).toContain("Replaces your copy and the skill folder; both are backed up first.");
    const plain = body({ bundleEdited: false });
    expect(plain).not.toContain("skill folder was edited");
    expect(plain).toContain("Replaces your copy; your version is backed up first.");
  });
});

describe("detail badge", () => {
  const base = (files?: { path: string; size: number; sha256: string; mode: "0644" | "0755" }[]) => ({
    market: { name: "Acme Market", url: "https://m.example" },
    agent: { id: "acme/auditor", author: { handle: "acme", verified: true }, title: "Auditor", summary: "s", category: "review", type: "worker", tags: [], icon: { kind: "curated", name: "shield", color: "red" }, license: "MIT",
      latestVersion: "1.0.0", tools: ["Read"], downloads: 1, rating: { average: null, count: 0 }, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
      versions: [{ version: "1.0.0", sha256: "ab", size: 1, tools: ["Read"], changelog: "", createdAt: "2026-01-01T00:00:00Z", yanked: null, ...(files ? { files } : {}) }], versionsCursor: null, requires: { tools: [], mcpServers: [], models: [] } },
    installed: null, revoked: [], reviews: null, downloads: null, warnings: [], stale: false,
  }) as unknown as DetailResponse;
  const html = (d: DetailResponse) => renderToStaticMarkup(<MarketDetail detail={d} tab="overview" tabHref={(t) => `#${t}`} actions={null} />);
  test("a version with files shows the Code badge and the file list; one without shows neither", () => {
    const withCode = html(base([{ path: "scripts/run.sh", size: 10, sha256: "x", mode: "0755" }]));
    expect(withCode).toContain(">Code<");
    expect(withCode).toContain("scripts/run.sh");
    const none = html(base());
    expect(none).not.toContain(">Code<");
    expect(none).not.toContain("Code files");
  });
});
