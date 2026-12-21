import { describe, expect, test } from "bun:test";
import { uploadQuery } from "../src/web/lib/workspace.attach.ts";
import { dropPlan, shouldRefocusRow } from "../src/web/lib/workspace.files.menu.ts";

// The Files panel's page-side rules behind T-870: the upload query, where a drop goes, and when a closed menu takes focus back.

describe("uploadQuery", () => {
  test("the project root is sent as an empty dir, so the server does not fall back to uploads/", () => {
    expect(new URLSearchParams(uploadQuery({ rootId: "/p", dir: "" }, "a b.txt")).get("dir")).toBe("");
    expect(uploadQuery({ rootId: "/p", dir: "" }, "a b.txt")).toBe("root=%2Fp&dir=&name=a+b.txt");
  });

  test("a folder is sent as is; no dir (the composer) and chat images leave it out", () => {
    expect(new URLSearchParams(uploadQuery({ rootId: "/p", dir: "docs/x" }, "a")).get("dir")).toBe("docs/x");
    expect(new URLSearchParams(uploadQuery({ rootId: "/p" }, "a")).has("dir")).toBe(false);
    expect(uploadQuery({ chat: true }, "i.png")).toBe("chat=1&name=i.png");
  });
});

describe("dropPlan", () => {
  test("a folder row, a file row's folder and the empty tree area (\"\") are taken as they are", () => {
    expect(dropPlan("docs", "src")).toEqual({ dir: "docs" });
    expect(dropPlan("", "src")).toEqual({ dir: "" });
  });

  test("outside the tree with a folder selected the owner chooses root or that folder; with none it is the root", () => {
    expect(dropPlan(undefined, "src")).toEqual({ choose: ["", "src"] });
    expect(dropPlan(undefined, "")).toEqual({ dir: "" });
  });
});

describe("shouldRefocusRow", () => {
  const el = (tagName: string, inDialog = false, isContentEditable = false) => ({ tagName, isContentEditable, closest: (s: string) => (inDialog && s === "dialog[open]" ? ({} as Element) : null) });

  test("a New File name input keeps its focus (taking it cancelled the input)", () => {
    expect(shouldRefocusRow(el("INPUT"))).toBe(false);
    expect(shouldRefocusRow(el("TEXTAREA"))).toBe(false);
    expect(shouldRefocusRow(el("DIV", false, true))).toBe(false);
    expect(shouldRefocusRow(el("BUTTON", true))).toBe(false);
  });

  test("a menu closed with Esc or by an action that opened nothing gives focus back to its row", () => {
    expect(shouldRefocusRow(el("BODY"))).toBe(true);
    expect(shouldRefocusRow(el("DIV"))).toBe(true);
    expect(shouldRefocusRow(null)).toBe(true);
  });
});
