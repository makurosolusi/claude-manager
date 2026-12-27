import { describe, expect, test } from "bun:test";
import { tallClasses } from "../src/web/app.tsx";

// Only which classes the shell gets is seen here: the heights themselves need a browser.

const at = (path: string, query = "") => tallClasses(path, new URLSearchParams(query));

describe("the shell around a timeline", () => {
  test("the window bounds the timeline pages, from sm up only", () => {
    for (const path of ["/requests", "/tasks"]) {
      const classes = Object.values(at(path, "mode=timeline")).join(" ").split(" ");
      expect(classes).toContain("sm:h-[calc(100dvh-var(--status-bar))]");
      expect(classes).toContain("sm:flex-1");
      expect(classes.every((c) => c.startsWith("sm:"))).toBe(true);
    }
  });

  test("lists, boards, a tab without a timeline and other pages stay as they were", () => {
    const plain = { column: false, main: false, footer: false } as const;
    for (const [path, query] of [["/requests", ""], ["/tasks", ""], ["/tasks", "mode=list"], ["/tasks", "mode=timeline&tab=needs"], ["/inbox", "mode=timeline"]]) {
      expect(at(path!, query)).toEqual(plain);
    }
  });

  test("the shell puts them on its column, main and footer", async () => {
    const app = await Bun.file(new URL("../src/web/app.tsx", import.meta.url)).text();
    for (const part of ["column", "main", "footer"]) expect(app).toContain(`, tall.${part})`);
  });
});
