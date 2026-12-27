import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { BOT_IDS, BotFace, FACE_RADIUS, type FaceState, FaceStateContext } from "../src/web/bots/index.ts";
import { ActFace } from "../src/web/components/act.mark.tsx";
import { AgentAvatar } from "../src/web/components/agent.avatar.tsx";
import { STACK_FACE, STACK_GAP } from "../src/web/components/face.stack.tsx";
import { Faces } from "../src/web/components/project.card.tsx";
import { SessionTitle } from "../src/web/components/session.row.tsx";
import type { SessionListRow } from "../src/server/dashboard.types.ts";
import type { Act } from "../src/web/lib/act.ts";

const PEOPLE = [...BOT_IDS, "default"];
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

  test("all 33 and the person without a trade differ from each other at every size", () => {
    for (const size of [20, 32, 56, 160]) expect(new Set(PEOPLE.map((id) => draw(id, size).replace(/data-bot="[^"]+"/, ""))).size).toBe(34);
  });

  test("the tile is rounded inline, so an old round class cannot cut it to a circle, and holds no clip ids", () => {
    const out = renderToStaticMarkup(<BotFace id="coder" className="rounded-full" />);
    expect(out).toContain('style="border-radius:26%;overflow:hidden"');
    expect(out).not.toContain("clipPath");
    expect(renderToStaticMarkup(<BotFace id="king" />)).toContain('style="border-radius:26%;overflow:hidden"');
  });
});

const CROWN = 'd="M39 40 L35 14', HELD = 'transform="translate(64 112) scale(1.45)"', DROPPED = 'transform="translate(0 8)"';

describe("the 20 other faces", () => {
  test("by size: the sign held between two hands, on the white disc, or left out; the hat always", () => {
    const big = draw("king", 64);
    for (const part of [CROWN, HELD]) expect(big).toContain(part);
    for (const part of [DISC, "data-accessory"]) expect(big).not.toContain(part);
    const listed = draw("king", 28);
    for (const part of [CROWN, DISC, 'd="M-9 8 L-11 -7']) expect(listed).toContain(part);
    expect(listed).not.toContain(HELD);
    const tiny = draw("king", 20);
    expect(tiny).toContain(CROWN);
    for (const part of [HELD, DISC, 'd="M-9 8 L-11 -7']) expect(tiny).not.toContain(part);
  });

  test.each([["sprout", 8], ["bunny", 8], ["whirly", 8], ["knight", 8], ["cozy", 8], ["blaze", 8], ["punk", 8], ["wizard", 10]] as const)("%s sits %i units lower at every size; the tile and the corner do not", (id, drop) => {
    for (const size of [20, 28, 64]) {
      const out = draw(id, size, "waiting");
      const dropped = `transform="translate(0 ${drop})"`;
      expect(out).toContain(dropped);
      expect(out.indexOf("<rect")).toBeLessThan(out.indexOf(dropped));
      expect(out).toContain(`</g><g><g transform="translate(${size < 40 ? "88 71" : "106 26"})">`);
    }
    expect(draw("king", 64)).not.toContain(DROPPED);
  });

  test.each(BOT_IDS.slice(13))("%s moves while working and asks with an amber ? while waiting", (id) => {
    for (const size of [28, 64]) {
      expect(draw(id, size, "working")).toContain("bot-m bot-m-");
      const waiting = draw(id, size, "waiting");
      for (const part of [QUESTION, "#ffc53d", NEWS]) expect(waiting).toContain(part);
    }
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

const web = (file: string) => readFileSync(join(import.meta.dir, "..", "src", "web", file), "utf8");
const worn = (act: Act | undefined, size: number) => renderToStaticMarkup(<ActFace act={act} size={size}><AgentAvatar role="coder" size={size} decorative /></ActFace>);
const badge = (html: string) => /data-person="([\w-]+)"/.exec(html)?.[1];
const KNOWN = ["read", "write", "run", "look", "web", "plan", "send", "brain", "speak", "hear", "save"] as const;

describe("a person inside ActFace", () => {
  test.each(KNOWN)("%s: its disc takes the emblem's corner from 40 px, the job sign's below", (act) => {
    for (const size of [40, 72]) {
      const out = worn(act, size);
      for (const part of ['data-s="working"', LAPTOP, 'data-live="working"']) expect(out).toContain(part);
      expect(out).not.toContain(EMBLEM);
      expect(badge(out)).toBe("now-top");
    }
    for (const size of [24, 28, 39]) {
      const out = worn(act, size);
      expect(out).toContain('data-s="working"');
      for (const part of [SIGN, RING, DISC]) expect(out).not.toContain(part);
      expect(badge(out)).toBe("now");
    }
  });

  test("think: its dots on the disc at every size from 24 px", () => {
    for (const size of [24, 28, 39]) expect(badge(worn("think", size))).toBe("now");
    for (const size of [40, 72]) expect(badge(worn("think", size))).toBe("now-top");
  });

  test.each(["tool"] as const)("%s: the same top right disc from 40 px; below, the job sign moves and there is no disc", (act) => {
    for (const size of [40, 72]) {
      const out = worn(act, size);
      expect(badge(out)).toBe("now-top");
      expect(out).toContain(`data-act="${act}"`);
      for (const part of [EMBLEM, DISC]) expect(out).not.toContain(part);
    }
    for (const size of [24, 28, 39]) {
      expect(badge(worn(act, size))).toBe("hidden");
      for (const part of [SIGN, RING, 'data-s="working"']) expect(worn(act, size)).toContain(part);
    }
  });

  test("under 24 px: the activity badge every face wears, and nothing of the person's own", () => {
    for (const act of [...KNOWN, "think", "tool", "you", "done", "failed", "helpers", "paused", "asleep"] as const) {
      const out = worn(act, 22);
      expect(badge(out)).toBeUndefined();
      expect(out).toContain("--badge:13px;--out:-3px");
      for (const part of [SIGN, NEWS, DISC]) expect(out).not.toContain(part);
    }
  });

  test.each([32, 72])("waiting for him, done, failed at %i px: the person's own disc; helpers, paused, asleep: their picture in the same corner", (size) => {
    for (const [act, mark] of [["you", QUESTION], ["done", CHECK], ["failed", BANG]] as const) {
      expect(worn(act, size)).toContain(mark);
      expect(badge(worn(act, size))).toBe("hidden");
    }
    for (const act of ["helpers", "paused", "idle", "asleep", "offline"] as const) {
      const out = worn(act, size);
      for (const part of [SIGN, EMBLEM, NEWS]) expect(out).not.toContain(part);
      expect(badge(out)).toBe(size < 40 ? "rest" : "rest-top");
      expect(out).toContain('data-s="idle"');
    }
    expect(web("act.css")).toContain('.act-face:is([data-act="paused"], [data-act="idle"], [data-act="asleep"], [data-act="offline"]) > :not(.act-badge) { opacity: 0.55; }');
  });

  test("no act, or no ActFace: still", () => {
    for (const part of [EMBLEM, LAPTOP]) expect(worn(undefined, 72)).toContain(part);
    for (const out of [worn(undefined, 32), avatar("coder", 32)]) {
      expect(out).toContain('data-s="idle"');
      expect(out).not.toContain("act-badge");
    }
  });

  test("the page's styles hide, place and colour the badge on a person only, and leave its eyes to the kit", () => {
    const act = web("act.css");
    const rules = [...act.matchAll(/^(.*\[data-person.*) \{/gm)].map((m) => m[1]!);
    expect(rules.length).toBeGreaterThan(4);
    for (const rule of rules) expect(rule).toStartWith(".act-face:has(svg[data-s]) > .act-badge[data-person");
    expect(act).toContain('[data-person="hidden"] { display: none; }');
    expect(act).toContain('[data-person^="now"] { border-color: #2f7bff; }');
    expect(act).toContain('[data-person$="-top"] { top: 0; bottom: auto; }');
    for (const [, rule] of act.matchAll(/^(.*\[data-eyes\]) \{/gm)) expect(rule).toEndWith(" svg:not([data-s]) [data-eyes]");
  });

  test("reduced motion: a still blue outline on a working face", () => {
    const reduced = /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/.exec(css)![1]!;
    expect(reduced.trim()).toBe('svg[data-s="working"] { outline: 2px solid #2f7bff; }');
  });

  test("at night a person closes its eyes and shows Zz; working and waiting ones are marked to stay awake", () => {
    const night = web("sleep.theme.css");
    const asleep = 'html[data-sleep] svg[data-bot]:not(:is([data-live="working"], [data-live="waiting"]) svg)';
    expect(night).toMatch(new RegExp(`${RegExp.escape(`${asleep} [data-eyes] {`)}[^}]*scaleY\\(0\\.12\\)`));
    expect(night).toMatch(new RegExp(`${RegExp.escape(`${asleep} [data-zz] {`)}\\s*display: inline`));
    for (const size of [32, 72]) {
      for (const act of ["asleep", "paused", "done", "failed", undefined] as const) {
        const out = worn(act, size);
        expect(out).not.toContain("data-live");
        for (const part of ['<svg', 'data-bot="coder"', 'data-eyes=""', 'data-zz="" display="none"']) expect(out).toContain(part);
      }
      for (const act of ["think", "hear", "save"] as const) expect(worn(act, size)).toContain('data-live="working"');
      for (const act of ["you", "helpers"] as const) expect(worn(act, size)).toContain('data-live="waiting"');
    }
  });

  test("the project card's row: side by side with the stack's gap, nothing covering", () => {
    const out = renderToStaticMarkup(<Faces faces={[{ name: "coder", manager: false }, { name: "tester", manager: false }]} />);
    expect(out).toContain(`class="flex ${STACK_GAP}"`);
    expect(out).not.toMatch(/margin-left|z-index/);
  });

  test.each(["presence.pill", "session.row", "workspace.speaker", "workspace.dock.now", "workspace.starters", "workspace.team.switcher", "workspace.activity"])("%s: no face in its row lies over another", (file) => {
    const source = web(`components/${file}.tsx`);
    expect(source).not.toMatch(/-space-x-|(?<![\w-])-ml-(1\.5|2)(?![\w.])|zIndex/);
    if (file !== "workspace.activity") expect(source).toContain("STACK_GAP");
  });

  test("a face, its stack and its frame share one soft corner", () => {
    expect(worn("run", 32)).toMatch(/class="act-face[^"]*rounded-\[26%\]/);
    expect(STACK_FACE).toContain(`rounded-[${FACE_RADIUS}]`);
    for (const file of ["agent.card", "division.member", "division.assign.picker"]) expect(web(`components/${file}.tsx`)).not.toMatch(/rounded-full bg-muted p-/);
  });
});

describe("whose face", () => {
  test("an agent he made: the person with the badge letter, on a background of its own", () => {
    for (const size of [20, 32, 56]) {
      const out = avatar("ui-ux", size);
      expect(out).toContain('data-bot="default"');
      expect(out).toContain(">U</text>");
      expect(out).toMatch(/<rect [^>]*?fill="#[0-9a-f]{6}"/);
    }
  });

  test("a chosen face wins over a trade in the name", () => {
    const out = avatar("data-researcher", 56, "bot:chef:red");
    expect(out).toContain('data-bot="chef"');
    expect(out).toContain("var(--bot-red)");
  });

  test("a session row on a phone: the project gives way with an ellipsis, the faces and the age keep their room", () => {
    const row = { id: "s1", title: "t", title_source: "set", project_cwd: "/a/very-long-project-name-that-goes-on", last_ts: null, main_agent: null, workers: [], agents: 3 };
    const out = renderToStaticMarkup(<SessionTitle r={row as unknown as SessionListRow} now={0} />);
    const line = out.slice(out.indexOf("sm:hidden\">", out.indexOf("text-fg-subtle sm:hidden")));
    expect(line).toMatch(/^sm:hidden"><span title="[^"]+" class="inline-flex [^"]*min-w-0 shrink"/);
    expect(line).toContain('<span class="min-w-0 truncate">');
    expect(line).toContain('<span class="shrink-0"><span class="group/tip');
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

  test("saved faces: the face's colour is the approved tile, another colour tints it, an unknown one is the role's person", () => {
    expect(avatar("ui-ux", 40, "bot:coder:green")).toContain('fill="#b6f0c8"');
    expect(avatar("coder", 40)).toContain('fill="#b6f0c8"');
    const red = avatar("coder", 40, "bot:coder:red");
    expect(red).toContain('fill="color-mix(in srgb, var(--bot-red) 38%, #fff)"');
    expect(red).not.toContain("#b6f0c8");
    expect(avatar("coder", 40, "bot:imp:red")).toContain('fill="#ffc0ba"');
    expect(avatar("coder", 40, "bot:imp:teal")).toContain('fill="color-mix(in srgb, var(--bot-teal) 38%, #fff)"');
    expect(avatar("coder", 40, "bot:nope:x")).toBe(avatar("coder", 40));
  });

  test("the accessible name stays", () => expect(avatar("coder", 32)).toContain('role="img" aria-label="Cody, the coder"'));
});
