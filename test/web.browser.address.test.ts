import { describe, expect, test } from "bun:test";
import { addressOf, GOOGLE_HOME, NAV_REFUSED, startPageOf } from "../src/web/lib/browser.address.ts";

const q = (text: string) => `https://www.google.com/search?q=${encodeURIComponent(text)}`;

describe("addressOf", () => {
  test("the default start page is Google", () => {
    expect(GOOGLE_HOME).toBe("https://www.google.com");
  });

  test("plain text becomes a Google search", () => {
    expect(addressOf("best pizza near me")).toEqual({ url: q("best pizza near me") });
    expect(addressOf("cats")).toEqual({ url: q("cats") });
    expect(addressOf("a&b=c d")).toEqual({ url: q("a&b=c d") });
    expect(addressOf("example.com is down?")).toEqual({ url: q("example.com is down?") });
  });

  test("a bare host gets https, local and private hosts get http", () => {
    expect(addressOf("example.com")).toEqual({ url: "https://example.com" });
    expect(addressOf("example.com:8080/x?y=1")).toEqual({ url: "https://example.com:8080/x?y=1" });
    expect(addressOf("localhost")).toEqual({ url: "http://localhost" });
    expect(addressOf("localhost:3000")).toEqual({ url: "http://localhost:3000" });
    expect(addressOf("127.0.0.1:8080/a")).toEqual({ url: "http://127.0.0.1:8080/a" });
    expect(addressOf("192.168.1.5")).toEqual({ url: "http://192.168.1.5" });
    expect(addressOf("10.0.0.2:81")).toEqual({ url: "http://10.0.0.2:81" });
    expect(addressOf("172.20.0.1")).toEqual({ url: "http://172.20.0.1" });
    expect(addressOf("8.8.8.8")).toEqual({ url: "https://8.8.8.8" });
    expect(addressOf("172.32.0.1")).toEqual({ url: "https://172.32.0.1" });
  });

  test("full http and https URLs pass unchanged", () => {
    expect(addressOf("http://example.com")).toEqual({ url: "http://example.com" });
    expect(addressOf(" https://example.com/a b ")).toEqual({ url: "https://example.com/a b" });
    expect(addressOf("HTTPS://Example.com/A")).toEqual({ url: "HTTPS://Example.com/A" });
  });

  test("other schemes are refused, text with a colon and spaces is a search", () => {
    expect(addressOf("javascript:alert(1)")).toEqual({ error: NAV_REFUSED });
    expect(addressOf("file:///etc/passwd")).toEqual({ error: NAV_REFUSED });
    expect(addressOf("data:text/html,hi")).toEqual({ error: NAV_REFUSED });
    expect(addressOf("note: buy milk")).toEqual({ url: q("note: buy milk") });
  });

  test("an emptied start page still opens Google", () => {
    expect(startPageOf("")).toBe(GOOGLE_HOME);
    expect(startPageOf("   ")).toBe(GOOGLE_HOME);
    expect(startPageOf("cats")).toBe(q("cats"));
    expect(startPageOf("javascript:x")).toBe("javascript:x");
  });

  test("an empty box is an error", () => {
    expect("error" in addressOf("   ")).toBe(true);
  });
});
