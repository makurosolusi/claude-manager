import { afterEach, beforeEach, expect, test } from "bun:test";
import { isValidElement, type ReactNode } from "react";
import { VideoBody } from "../src/web/components/video.widget.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { lastBreak, rememberBreak } from "../src/web/lib/break.window.ts";
import { resetVideo, videoState } from "../src/web/lib/video.widget.ts";

// The site picked inside the widget is the one the Video button opens next time.

const real = { fetch: globalThis.fetch, window: globalThis.window, localStorage: globalThis.localStorage };

beforeEach(() => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  globalThis.localStorage = storage as unknown as Storage;
  globalThis.window = { localStorage: storage } as unknown as Window & typeof globalThis;
  resetSession();
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/session") return Response.json({ token: "t", write: true });
    return Response.json({ id: "v1", site: (JSON.parse(String(init!.body)) as { site: string }).site });
  }) as typeof fetch;
});
afterEach(() => {
  resetVideo();
  Object.assign(globalThis, real);
});

/** The onClick of the element whose text is `label`. */
function clickOf(node: ReactNode, label: string): (() => void) | undefined {
  if (Array.isArray(node)) return node.map((n) => clickOf(n, label)).find(Boolean);
  if (!isValidElement<{ children?: ReactNode; onClick?: () => void }>(node)) return undefined;
  return node.props.children === label ? node.props.onClick : clickOf(node.props.children, label);
}

test("switching the site inside the widget is remembered for the next open", async () => {
  rememberBreak("tiktok", "panel");
  const tree = VideoBody({ video: { ...videoState(), id: "v1", site: "tiktok" }, hostname: "127.0.0.1" });
  clickOf(tree, "YouTube")!();
  await new Promise((r) => setTimeout(r, 0));

  expect(videoState().site).toBe("youtube");
  expect(lastBreak()).toEqual({ site: "youtube", mode: "panel" });
});
