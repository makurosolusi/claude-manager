import { afterEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import {
  BOT_COLORS, BOT_DESIGN, BOT_IDS, BOT_LABEL, BotFace, BotGallery, BotGrid, BotPicker, botRef, galleryColor, parseBotRef, ROBOT_LOOK,
} from "../src/web/bots/index.ts";
import { ICON_COLORS } from "../src/market/contract/contract.types.ts";
import { FacesPage } from "../src/web/pages/faces.page.tsx";
import { FaceMenu, newAgentHref, wearFace } from "../src/web/components/faces.menu.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import type { AgentRow } from "../src/server/agents.types.ts";

const face = (id: string, size: number, color?: string) => renderToStaticMarkup(<BotFace id={id} size={size} color={color} />);
const PRESETS = ["manager", "architect", "researcher", "coder", "reviewer", "writer", "steward", "releaser", "tester", "debugger", "seo", "toolsmith", "critic"];
const KIT = join(import.meta.dir, "..", "src", "web", "bots");

describe("bot kit catalogue", () => {
  test("33 unique ids, the 13 presets first, each with a label and a unique design", () => {
    expect(BOT_IDS).toHaveLength(33);
    expect(new Set(BOT_IDS).size).toBe(33);
    expect(BOT_IDS.slice(0, 13)).toEqual(PRESETS as never);
    for (const id of BOT_IDS) expect(BOT_LABEL[id]).toMatch(/^[A-Z]\w+$/);
    expect(Object.keys(BOT_DESIGN).sort()).toEqual([...BOT_IDS].sort());
    const robots = Object.keys(ROBOT_LOOK);
    expect(robots.sort()).toEqual(["manager", ...BOT_IDS.slice(13)].sort());
    expect(new Set(Object.values(ROBOT_LOOK).map((l) => l.accessory)).size).toBe(21);
  });

  test("palette is the market contract's ICON_COLORS", () => expect([...BOT_COLORS]).toEqual([...ICON_COLORS]));

  test("refs: botRef and parseBotRef round-trip; the market's '<id>:<colour>' parses too; unknown parts are null", () => {
    expect(botRef("imp", "red")).toBe("bot:imp:red");
    expect(parseBotRef("bot:imp:red")).toEqual({ id: "imp", color: "red" });
    expect(parseBotRef("imp:red")).toEqual({ id: "imp", color: "red" });
    for (const bad of ["bot:nope:red", "bot:imp:magenta", "bot:imp:red:x", "", undefined, 3]) expect(parseBotRef(bad)).toBeNull();
  });

  test("the kit imports nothing outside its folder but src/bots/bot.ids.ts (scripts/bots.sync.ts copies both into agent-market)", () => {
    for (const f of readdirSync(KIT).filter((n) => /\.tsx?$/.test(n))) {
      const imports = [...readFileSync(join(KIT, f), "utf8").matchAll(/from "([^"]+)"/g)].map((m) => m[1]!);
      expect(imports.filter((i) => i !== "react" && i !== "../../bots/bot.ids.ts" && !i.startsWith("./"))).toEqual([]);
    }
  });

  test("every kit file stays under the 500-line limit", () => {
    for (const f of readdirSync(KIT)) expect(readFileSync(join(KIT, f), "utf8").split("\n").length).toBeLessThan(500);
  });
});

describe("BotFace", () => {
  test.each([40, 160])("every id renders its own data-bot and a distinct drawing at %i px", (size) => {
    const out = BOT_IDS.map((id) => face(id, size));
    BOT_IDS.forEach((id, i) => expect(out[i]).toContain(`data-bot="${id}"`));
    const drawings = out.map((h) => h.replace(/data-bot="[^"]+"|data-accessory="[^"]+"|aria-label="[^"]+"|var\(--bot-\w+\)/g, ""));
    expect(new Set(drawings).size).toBe(33);
  });

  test("size: details and mouth only from 30 px, disc from 96, blink from 140", () => {
    expect(face("sprout", 20)).not.toContain("data-detail");
    expect(face("sprout", 20)).not.toContain("data-mouth");
    expect(face("sprout", 40)).toContain("data-detail");
    expect(face("sprout", 40)).toContain('data-mouth="smile"');
    expect(face("sprout", 40)).not.toContain("data-disc");
    expect(face("sprout", 96)).toContain("data-disc");
    expect(face("sprout", 160)).toContain("data-blink");
  });

  test("colour: a palette name uses its token, any other value is used as is, omitted = the bot's own colour", () => {
    expect(face("imp", 40, "teal")).toContain('fill="var(--bot-teal)"');
    expect(face("imp", 40, "var(--ext-3)")).toContain('fill="var(--ext-3)"');
    expect(face("imp", 40)).toContain(`fill="var(--bot-${BOT_DESIGN.imp.color})"`);
  });

  test("accessible name: '<Label> bot' by default, title wins, decorative hides it; unknown ids draw the default bot", () => {
    expect(face("knight", 40)).toContain('aria-label="Knight bot"');
    expect(renderToStaticMarkup(<BotFace id="knight" title="My agent" />)).toContain('aria-label="My agent"');
    const d = renderToStaticMarkup(<BotFace id="knight" decorative />);
    expect(d).toContain('aria-hidden="true"');
    expect(d).not.toContain("aria-label");
    expect(face("nope", 40)).toContain('data-bot="default"');
    expect(renderToStaticMarkup(<BotFace id="nope" letter="Q" size={40} />)).toContain(">Q</text>");
  });
});

describe("picker and gallery", () => {
  test("BotPicker: 33 bot radios and 12 colour radios, the chosen ones checked", () => {
    const out = renderToStaticMarkup(<BotPicker name="f" value={{ id: "chef", color: "pink" }} onChange={() => {}} />);
    expect(out.match(/name="f-bot"/g)).toHaveLength(33);
    expect(out.match(/name="f-color"/g)).toHaveLength(12);
    expect(out).toMatch(/<input[^>]*aria-label="Chef"[^>]*checked=""/);
    expect(out).toMatch(/<input[^>]*aria-label="pink"[^>]*checked=""/);
    expect(out.match(/checked=""/g)).toHaveLength(2);
  });

  test("gallery renders all 33 by name, the id only when it differs, swatches plus 'own', sizes and previews", () => {
    const out = renderToStaticMarkup(<BotGallery />);
    const plain = (s: string) => s.toLowerCase().replace(/[\s-]/g, "");
    for (const id of BOT_IDS) {
      expect(out).toContain(`>${BOT_LABEL[id]}</span>`);
      expect(out.includes(`>${id}</code>`)).toBe(plain(BOT_LABEL[id]) !== plain(id));
    }
    expect(out.match(/data-bot="/g)).toHaveLength(33);
    expect(out.match(/name="gallery-color"/g)).toHaveLength(13);
    expect(out.match(/name="gallery-size"/g)).toHaveLength(3);
    expect(out.match(/name="gallery-theme"/g)).toHaveLength(3);
  });

  test("colour switch: 'own' keeps each bot's colour, a picked colour paints all 33; size and forced theme apply", () => {
    expect(galleryColor("imp", "own")).toBe(BOT_DESIGN.imp.color);
    expect(galleryColor("imp", "lime")).toBe("lime");
    const red = renderToStaticMarkup(<BotGrid color="red" size={160} theme="dark" onPick={() => {}} />);
    expect(red.match(/<rect x="10" y="16" width="44" height="38" rx="\d+" fill="var\(--bot-red\)"/g)).toHaveLength(20);
    // The releaser's own colour is red, so its tile stays as drawn; the 12 other people are tinted.
    expect(red.match(/fill="color-mix\(in srgb, var\(--bot-red\) 38%, #fff\)"/g)).toHaveLength(12);
    expect(red.match(/width="160" height="160"/g)).toHaveLength(33);
    expect(red).toContain('data-bot-theme="dark"');
    const own = renderToStaticMarkup(<BotGrid color="own" size={40} theme="page" onPick={() => {}} />);
    expect(own).not.toContain("data-bot-theme");
    expect(new Set([...own.matchAll(/fill="var\(--bot-(\w+)\)"/g)].map((m) => m[1])).size).toBe(12);
  });

  test("Bot faces page: every face opens a menu; 'New agent' opens the create form with the face", () => {
    const out = renderToStaticMarkup(<FacesPage dataVersion={0} />);
    expect(out).toContain(">Bot faces</h1>");
    expect(out.match(/data-bot="/g)).toHaveLength(33);
    expect(out.match(/aria-haspopup="menu"/g)).toHaveLength(33);
    expect(out).not.toContain("copy its ref");
    expect(newAgentHref("bot:imp:red")).toBe("#/agents?new=1&icon=bot%3Aimp%3Ared");
  });
});

const agent = (name: string, over: Partial<AgentRow> = {}) => ({ name, kind: "preset", customized: [], ...over }) as unknown as AgentRow;
const menu = (write: boolean | null, agents: AgentRow[] | undefined, error?: string) =>
  renderToStaticMarkup(<FaceMenu face="bot:imp:red" write={write} agents={agents} error={error} onUse={() => {}} onCopy={() => {}} onRetry={() => {}} />);

describe("face menu", () => {
  test("offers the owner's agents, marks the one wearing the face and says why others are missing", () => {
    const out = menu(true, [agent("coder", { icon: "bot:imp:red" }), agent("mine", { kind: "custom" }), agent("Explore", { kind: "external" })]);
    expect(out).toContain("Cody");
    expect(out).toContain("mine");
    expect(out).not.toContain("Explore");
    expect(out).toContain("Agents from files or plugins keep their own face.");
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*>.*?wears it now/);
    expect(out).toContain("Copy its name");
  });
  test("Central is listed by its proper name, with its key beside it", () => {
    expect(menu(true, [agent("central")])).toMatch(/>Central<\/span><code[^>]*>central<\/code>/);
  });
  test("read-only or unknown: only the name can be copied", () => {
    for (const write of [false, null]) {
      const out = menu(write, [agent("coder")]);
      expect(out.match(/role="menuitem"/g)).toHaveLength(1);
      expect(out).toContain("Copy its name");
    }
  });
  test("loading and a failed list", () => {
    expect(menu(true, undefined)).toContain("Loading your agents…");
    const failed = menu(true, undefined, "boom");
    expect(failed).toContain("Could not load your agents: boom");
    expect(failed).toContain("Try again");
  });
});

describe("wearing a face", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; resetSession(); });
  const record = () => {
    const sent: { url: string; method: string; etag: string; body: unknown }[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      if (init?.method) sent.push({ url: String(url), method: init.method, etag: (init.headers as Record<string, string>)["If-Match"]!, body: JSON.parse(String(init.body)) });
      return Response.json({ token: "t", etag: "e2", agent: {} });
    }) as unknown as typeof fetch;
    return sent;
  };

  test("saves through the agents write route; Undo restores no own face", async () => {
    const sent = record();
    const done = await wearFace(agent("coder"), "bot:imp:red", "e1");
    await done.undo(done.etag);
    expect(sent).toEqual([
      { url: "/api/agents/coder", method: "PATCH", etag: "e1", body: { icon: "bot:imp:red" } },
      { url: "/api/agents/coder", method: "PATCH", etag: "e2", body: { reset: ["icon"] } },
    ]);
  });
  test("Undo restores the face the agent had chosen", async () => {
    const sent = record();
    const done = await wearFace(agent("coder", { icon: "bot:chef:pink", customized: ["icon"] }), "bot:imp:red", "e1");
    await done.undo(done.etag);
    expect(sent[1]!.body).toEqual({ icon: "bot:chef:pink" });
  });
});
