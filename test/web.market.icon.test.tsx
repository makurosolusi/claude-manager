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

  test("an unknown curated name or a missing icon falls back to the avatar", () => {
    expect(html({ kind: "curated", name: "not-in-the-list", color: "blue" })).toContain("data-avatar");
    expect(html(undefined)).toContain("data-avatar");
    expect(iconKind({ kind: "curated", name: "constructor", color: "blue" })).toBe("avatar");
  });
});
