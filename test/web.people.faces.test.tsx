import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { BOT_IDS, BotFace, type FaceState, FaceStateContext } from "../src/web/bots/index.ts";
import { AgentAvatar } from "../src/web/components/agent.avatar.tsx";

const PEOPLE = [...BOT_IDS.slice(0, 13), "default"];
const css = readFileSync(join(import.meta.dir, "..", "src", "web", "bots", "bots.css"), "utf8");

const draw = (id: string, size: number, state?: FaceState, covered = false, letter = "") => {
  const face = <BotFace id={id} size={size} letter={letter} decorative />;
  return renderToStaticMarkup(state ? <FaceStateContext value={{ state, covered }}>{face}</FaceStateContext> : face);
};
const avatar = (role: string, size: number, icon?: string) => renderToStaticMarkup(<AgentAvatar role={role} size={size} icon={icon} />);

const LAPTOP = 'd="M52 106 L43 114 L52 122"', EMBLEM = 'd="M102 14 C96 14', SIGN = 'd="M-4 -7 L-10.5 0 L-4 7"', HEADPHONES = 'd="M38 48 C36 6 92 6 90 48"';
const RING = "bot-m-ring", NEWS = "bot-news", QUESTION = "bot-m-dot", CHECK = 'd="M-7.5 0 L-2 6 L8 -6"', BANG = 'd="M0 -9 V2"';
const SAD = 'd="M59 65 Q64 60 69 65"', GRIN = 'd="M57.5 60.5 H70.5', DISC = 'r="18"';

describe("a person by size", () => {
  test("56 px, no state around it: headphones, laptop and braces emblem, standing still", () => {
    const out = draw("coder", 56);
    for (const part of [HEADPHONES, LAPTOP, EMBLEM, 'data-s="idle"', 'viewBox="0 0 128 128"']) expect(out).toContain(part);
    for (const part of [SIGN, RING, NEWS]) expect(out).not.toContain(part);
    // Every movement needs a state other than idle.
    for (const [, selector] of css.matchAll(/^ {2}([^{}\n]*bot-[^{}\n]*)\{[^}]*animation[^}]*\}/gm)) expect(selector).toMatch(/^\[data-s="(working|waiting|done|trouble)"\]/);
  });

  test("24 to 39 px: head, hat and one job sign; the body's tool and emblem are left out", () => {
    for (const size of [24, 32, 39]) {
      const out = draw("coder", size);
      for (const part of [HEADPHONES, SIGN, DISC]) expect(out).toContain(part);
      for (const part of [LAPTOP, EMBLEM]) expect(out).not.toContain(part);
    }
    expect(draw("coder", 40)).toContain(LAPTOP);
  });

  test("under 24 px: head and hat only", () => {
    const out = draw("coder", 20);
    expect(out).toContain(HEADPHONES);
    for (const part of [SIGN, DISC, LAPTOP, "data-zz"]) expect(out).not.toContain(part);
  });

  test("the 13 roles and the person without a trade differ from each other at every size", () => {
    for (const size of [20, 32, 56, 160]) expect(new Set(PEOPLE.map((id) => draw(id, size).replace(/data-bot="[^"]+"/, ""))).size).toBe(14);
  });

  test("the tile is rounded inline, so an old round class cannot cut it to a circle, and holds no clip ids", () => {
    const out = renderToStaticMarkup(<BotFace id="coder" className="rounded-full" />);
    expect(out).toContain('style="border-radius:26%;overflow:hidden"');
    expect(out).not.toContain("clipPath");
    expect(renderToStaticMarkup(<BotFace id="king" />)).toContain('style="border-radius:26%;overflow:hidden"');
  });
});

describe("a person by state", () => {
  test("working at 32 px: the job sign stays, with the turning blue ring", () => {
    const out = draw("coder", 32, "working");
    for (const part of ['data-s="working"', SIGN, RING, "#2f7bff"]) expect(out).toContain(part);
    expect(out).not.toContain(NEWS);
  });

  test("the host covers the corner: neither the job sign nor the ring is drawn there", () => {
    for (const part of [SIGN, RING, DISC]) expect(draw("coder", 32, "working", true)).not.toContain(part);
    expect(draw("coder", 72, "working", true)).not.toContain(EMBLEM);
    expect(draw("coder", 72, "working")).toContain(EMBLEM);
  });

  test.each([32, 72])("waiting, done and trouble at %i px: their own disc and face, in place of the sign or emblem", (size) => {
    const out = { waiting: draw("coder", size, "waiting"), done: draw("coder", size, "done"), trouble: draw("coder", size, "trouble") };
    for (const [part, state] of [[QUESTION, "waiting"], ["#ffc53d", "waiting"], [CHECK, "done"], ["#2fbf6b", "done"], [GRIN, "done"], [BANG, "trouble"], ["#e5484d", "trouble"], [SAD, "trouble"]] as const)
      expect([part, out[state].includes(part)]).toEqual([part, true]);
    for (const svg of Object.values(out)) {
      expect(svg).toContain(NEWS);
      for (const part of [SIGN, EMBLEM]) expect(svg).not.toContain(part);
    }
    // The state reads from the still picture alone: three different ones.
    expect(new Set([draw("coder", size), ...Object.values(out)].map((s) => s.replace(/ (class|data-s)="[^"]*"/g, ""))).size).toBe(4);
  });

  test("every movement drawn has its rule and keyframes, all under no-preference", () => {
    const moves = new Set(PEOPLE.flatMap((id) => [32, 72].flatMap((size) => (["working", "waiting"] as const).flatMap((s) => [...draw(id, size, s, false, "A").matchAll(/bot-m-(\w+)/g)].map((m) => m[1]!)))));
    expect(moves.size).toBeGreaterThan(15);
    const guarded = [...css.matchAll(/@media \(prefers-reduced-motion: no-preference\) \{([\s\S]*?)\n\}/g)].map((m) => m[1]!).join("");
    for (const move of moves) {
      const name = new RegExp(`\\.bot-m-${move} \\{[^}]*animation(?:-name)?: (bot-p-\\w+)`).exec(guarded)?.[1];
      expect([move, Boolean(name) && css.includes(`@keyframes ${name} {`)]).toEqual([move, true]);
    }
    expect(css.replace(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\n\}/g, "")).not.toContain("animation");
  });
});

describe("whose face", () => {
  test("an agent he made: the person with the badge letter, the tile in the agent's hue", () => {
    for (const size of [20, 32, 56]) {
      const out = avatar("ui-ux", size);
      expect(out).toContain('data-bot="default"');
      expect(out).toContain(">U</text>");
      expect(out).toMatch(/fill="color-mix\(in srgb, var\(--ext-\d+\) 38%, #fff\)"/);
    }
  });

  test("a letter that is markup is shown as text", () => {
    const out = avatar("<b>x", 56);
    expect(out).toContain(">&lt;</text>");
    expect(out).toContain('aria-label="&lt;b&gt;x agent"');
    expect(out).not.toContain("<b>");
  });

  test("no name: the tile as drawn, no letter, no empty disc", () => {
    for (const role of ["", "main"]) {
      const out = avatar(role, 32);
      expect(out).toContain('fill="#f1ede2"');
      expect(out).not.toContain(DISC);
      expect(out.replace(/<g data-zz.*?<\/g>/, "")).not.toContain("<text");
    }
  });

  test("saved faces: the role's colour is the approved tile, another colour tints it, the 20 others stay robots, an unknown one is the role's person", () => {
    expect(avatar("ui-ux", 40, "bot:coder:green")).toContain('fill="#b6f0c8"');
    expect(avatar("coder", 40)).toContain('fill="#b6f0c8"');
    const red = avatar("coder", 40, "bot:coder:red");
    expect(red).toContain('fill="color-mix(in srgb, var(--bot-red) 38%, #fff)"');
    expect(red).not.toContain("#b6f0c8");
    const king = avatar("coder", 40, "bot:king:amber");
    expect(king).toContain('data-accessory="crown"');
    expect(king).toContain('fill="var(--bot-amber)"');
    expect(king).not.toContain("data-s=");
    expect(avatar("coder", 40, "bot:nope:x")).toBe(avatar("coder", 40));
  });

  test("the accessible name stays", () => expect(avatar("coder", 32)).toContain('role="img" aria-label="Cody, the coder"'));
});
