import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { iconKind, MarketIcon } from "../src/web/components/market.icon.tsx";

const SHA = "a".repeat(64); // test-only
const html = (icon: Parameters<typeof MarketIcon>[0]["icon"]) => renderToStaticMarkup(<MarketIcon id="acme/auditor" icon={icon} market="Acme Market" size={56} />);

describe("MarketIcon", () => {
  test("a png icon renders an img through the verifying route", () => {
    const out = html({ kind: "png", sha256: SHA });
    expect(out).toContain(`src="/api/market/icon/${SHA}?market=Acme%20Market"`);
    expect(out).not.toContain("data-avatar");
  });

  test("a curated icon renders its lucide glyph with the curated colour", () => {
    const out = html({ kind: "curated", name: "shield", color: "red" });
    expect(out).toContain('data-icon="shield"');
    expect(out).toContain("text-red-600");
    expect(out).not.toContain("data-avatar");
  });

  // test-only: the ids agent-market offers in its icon picker (src/icons/icon.curated.ts CURATED_ICONS)
  test.each(["search-check", "flask-conical", "file-text", "bug", "shield", "code", "terminal", "wrench"])("market curated id %s renders its glyph", (name) => {
    expect(iconKind({ kind: "curated", name, color: "blue" })).toBe("curated");
    expect(html({ kind: "curated", name, color: "blue" })).toContain(`data-icon="${name}"`);
  });

  test("a bot icon renders that bot face in its palette colour", () => {
    expect(iconKind({ kind: "bot", name: "wizard", color: "teal" })).toBe("bot");
    const out = html({ kind: "bot", name: "wizard", color: "teal" });
    expect(out).toContain('data-bot="wizard"');
    expect(out).toContain("var(--bot-teal)");
    expect(out).not.toContain("data-avatar");
  });

  test("an unknown curated name or a missing icon falls back to the avatar", () => {
    expect(html({ kind: "curated", name: "not-in-the-list", color: "blue" })).toContain("data-avatar");
    expect(html(undefined)).toContain("data-avatar");
    expect(iconKind({ kind: "curated", name: "constructor", color: "blue" })).toBe("avatar");
  });
});
