import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { FlagBadge } from "@/components/claude.flag.badge.tsx";
import { StatusBadge } from "@/components/claude.mcp.tsx";
import { InstallChips } from "@/components/market.card.tsx";
import { forwardIcon, kindIcon, linkIcon } from "@/components/remote.marks.ts";
import { ServiceCardView } from "@/components/service.card.tsx";
import { LineMark } from "@/components/settings.mark.tsx";
import { LeakWarning } from "@/components/telegram.steps.tsx";
import { NewMark } from "@/components/whatsnew.item.tsx";
import { VoiceCardView } from "@/components/speech.voice.card.tsx";
import { Ban, CircleHelp, CircleSlash, Info, OctagonX, Pause, TriangleAlert, WifiOff } from "lucide-react";
import { SeenTile } from "@/components/browser.seen.tile.tsx";
import { ReportRow } from "@/components/remote.reports.tsx";
import type { McpServer } from "../src/server/claude.types.ts";

const html = renderToStaticMarkup;
const noop = () => {};

describe("marks on the settings pages", () => {
  test("market: installed is a check, an update a download", () => {
    const out = html(<InstallChips installed={{ version: "1.0.0", update: true } as never} />);
    expect(out).toContain("lucide-check");
    expect(out).toContain("lucide-download");
  });

  test("claude settings: a server's state and a flag carry their pictures, an unknown flag none", () => {
    expect(html(<StatusBadge s={{ status: "rejected" } as McpServer} />)).toContain("lucide-ban");
    expect(html(<FlagBadge flag="secret" />)).toContain("lucide-lock");
    expect(html(<FlagBadge flag="something-else" />)).not.toContain("<svg");
  });

  test("speech: a recommended voice has the thumb", () => {
    const card = { key: "a", voiceName: "Ana", model: { id: "m", name: "M" }, recommended: true, inUse: false, usable: true, langs: [], price: null } as never;
    const out = html(<VoiceCardView card={card} provider="P" preview={{ playingKey: null, loadingKey: null, error: null } as never} write compared={false} compareFull={false} lang="" onUse={noop} onCompare={noop} />);
    expect(out).toContain("lucide-thumbs-up");
  });

  test("remote: each link, forward and report kind has one picture", () => {
    expect(linkIcon("down")).toBe(WifiOff);
    expect(linkIcon("connected", false)).toBe(CircleSlash);
    expect(linkIcon("unchecked")).toBe(CircleHelp);
    expect(forwardIcon({ state: "connected", listening: false } as never)).toBe(TriangleAlert);
    expect(forwardIcon({ state: "connected", paused: true } as never)).toBe(Pause);
    expect(forwardIcon({ state: "down", blocked: "port-in-use" } as never)).toBe(Ban);
    expect([kindIcon("blocker"), kindIcon("unheard-of")]).toEqual([OctagonX, Info]);
  });

  test("remote report: the kind badge carries its picture", () => {
    const g = { head: { id: "1", kind: "blocker", title: "Stuck", body: "", ts: 0, createdAt: 0, ackedAt: null }, ids: ["1"], count: 1 } as never;
    expect(html(<ReportRow g={g} now={0} busy={false} onAck={noop} />)).toContain("lucide-octagon-x");
  });

  test("browser: watch only has the eye", () => {
    const seen = { id: "1", kind: "playwright", program: "a-program", firstSeen: 0, starter: null, copy: false, canStop: false } as never;
    expect(html(<SeenTile seen={seen} feed={null} connected={false} now={0} />)).toContain("lucide-eye");
  });

  test("a plain-text state keeps its line: the picture is inline and hidden from speech", () => {
    const out = html(<p><LineMark icon={TriangleAlert} small />Failed</p>);
    expect(out).toContain('aria-hidden="true"');
    expect(out).toContain("inline");
    expect(out).toContain("size-3");
  });

  test("telegram: a bad token shape warns with its picture", () => {
    expect(html(<LeakWarning />)).toContain("lucide-triangle-alert");
  });

  test("what's new: an unread change sparkles instead of a dot", () => {
    const out = html(<NewMark />);
    expect(out).toContain("lucide-sparkles");
  });

  test("machine service: read-only is a lock", () => {
    const out = html(<ServiceCardView status={{ supported: true } as never} readOnly pending={null} error={null} confirming={false} onRun={noop} onAskStop={noop} onConfirmStop={noop} onCancelStop={noop} onCloseError={noop} />);
    expect(out).toContain("lucide-lock");
  });
});
