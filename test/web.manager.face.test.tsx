import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PEOPLE } from "../src/host/manager.people.ts";
import { ALL_ANIMALS } from "../src/host/manager.animals.ts";
import { ActFace } from "../src/web/components/act.mark.tsx";
import { BotIdentity } from "../src/web/components/bot.identity.tsx";
import { FaceStack } from "../src/web/components/face.stack.tsx";
import { hasFace, ManagerAvatar } from "../src/web/components/manager.avatar.tsx";
import { RowMeta } from "../src/web/components/workspace.projects.mark.tsx";
import { SpeakerFace } from "../src/web/components/workspace.speaker.tsx";
import { faceIcon, notifySystem, type SystemDeps } from "../src/web/lib/peer.system.ts";
import type { Speaker } from "../src/web/lib/workspace.persona.ts";
import { Formerly } from "../src/web/managers/manager.former.tsx";
import { LOOKS } from "../src/web/managers/manager.looks.ts";
import type { Act } from "../src/web/lib/act.ts";

const html = renderToStaticMarkup;
const faceIn = (act: Act, size: number) => html(<ActFace act={act} size={size}><ManagerAvatar animal="lena" call="lena" size={size} /></ActFace>);
const row = (mark: "working" | "waiting" | "paused" | null, animal = "lena") => html(<RowMeta who={{ animal, name: animal }} mark={mark} words={mark ? "Words" : ""} at={null} />);

describe("the looks", () => {
  test("there is one for each name of the host's list, and no name is also an animal", () => {
    expect([...LOOKS.keys()]).toEqual([...PEOPLE]);
    expect(ALL_ANIMALS.filter((a) => LOOKS.has(a.id))).toEqual([]);
  });
  test("every name draws", () => {
    for (const name of PEOPLE) expect(html(<ManagerAvatar animal={name} state="waiting" size={56} />)).not.toContain("undefined");
  });
});

describe("a manager's face", () => {
  test("at rest in a row: the person at 20 px, still, no ring, named by the call name", () => {
    const face = html(<ManagerAvatar animal="lena" call="lena" size={16} />);
    expect(face).toContain('data-m="still"');
    expect(face).toContain('width="20"');
    expect(face).toContain('aria-label="Lena"');
    expect(face).not.toContain("mg-ring");
    expect(row(null)).toContain('data-m="still"');
  });
  test("a working row: ring and moving head, named so, no small mark beside the words, the words keep their colour", () => {
    const out = row("working");
    expect(out).toContain('data-m="working"');
    expect(out).toContain('stroke="#3b82f6"');
    expect(out).toContain('class="mg-head"');
    expect(out).toContain('aria-label="Lena, working"');
    expect(out).not.toContain("data-mark");
    expect(out).toContain("text-tone-info");
  });
  test("waiting shows the hand from 40 px only", () => {
    const big = html(<ManagerAvatar animal="lena" size={40} state="waiting" />);
    const small = html(<ManagerAvatar animal="lena" size={32} state="waiting" />);
    expect(big).toContain("mg-hand");
    expect(small).not.toContain("mg-hand");
    for (const out of [big, small]) expect(out).toContain('stroke="#f5a524"');
  });
  test("a running speaker: ring and the activity's disc at 28 px, the ring only at 22", () => {
    const speaker: Speaker = { role: "manager", nickname: "Max", title: "Manager", icon: null, manager: true, call: "lena", animal: "lena" } as Speaker;
    const at28 = html(<SpeakerFace speaker={speaker} size={28} act="run" />);
    expect(at28).toContain('data-m="working"');
    expect(at28).toContain('data-manager="disc"');
    const at22 = html(<SpeakerFace speaker={speaker} size={22} act="run" />);
    expect(at22).toContain('data-m="working"');
    expect(at22).toContain('data-manager="none"');
  });
  test("paused and asleep: head down, no ring", () => {
    for (const act of ["paused", "asleep"] as const) {
      const out = faceIn(act, 40);
      expect(out).toContain('data-m="asleep"');
      expect(out).not.toContain("mg-ring");
      expect(out).toContain('data-manager="none"');
    }
    expect(row("paused")).toContain('data-m="asleep"');
  });
  test("helpers: a still face with the disc, no ring", () => {
    const out = faceIn("helpers", 40);
    expect(out).toContain('data-m="still"');
    expect(out).toContain('data-manager="disc"');
    expect(out).not.toContain("mg-ring");
  });
  test("an animal is drawn as before, with the row's small mark", () => {
    const out = row("working", "parrot");
    expect(out).toContain('data-animal="parrot"');
    expect(out).toContain("width:16px");
    expect(out).toContain('data-mark="working"');
    expect(out).not.toContain("data-m=");
  });
  test("an unknown id or none draws no face", () => {
    expect(hasFace("naga")).toBeFalse();
    expect(hasFace("constructor")).toBeFalse();
    expect(hasFace(undefined)).toBeFalse();
    expect(html(<ManagerAvatar animal="naga" call="x" />)).toBe("");
    expect(html(<BotIdentity name="manager" manager animal="naga" />)).toContain("data-bot");
    expect(html(<BotIdentity name="manager" manager animal="naga" />)).not.toContain("data-animal");
  });
  test("two Lenas on one page share no clip id, and each points at its own", () => {
    const out = html(<><ManagerAvatar animal="lena" size={56} /><ManagerAvatar animal="lena" size={56} /></>);
    const ids = [...out.matchAll(/clipPath id="([^"]+)"/g)].map((m) => m[1]!);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
    for (const id of ids) expect(out).toContain(`url(#${id})`);
  });
  test("movement is only for those who did not ask for less of it", async () => {
    const css = await Bun.file(new URL("../src/web/managers/manager.face.css", import.meta.url)).text();
    const moving = css.slice(css.indexOf("@media (prefers-reduced-motion: no-preference)"), css.indexOf("@keyframes"));
    expect(css.match(/animation:/g)!.length).toBe(moving.match(/animation:/g)!.length);
  });
  test("the manager's own face takes the place of the role's face, decorative beside its name", () => {
    const out = html(<BotIdentity name="manager" manager animal="lena" label="lena" act="think" />);
    expect(out).toContain('data-m="working"');
    expect(out).not.toContain("Lena, working");
    expect(out).not.toContain("data-s=");
  });
  test("the newest former name, only when there is one", () => {
    expect(html(<Formerly aliases={["owl", "parrot"]} />)).toContain("Formerly Parrot");
    expect(html(<Formerly aliases={[]} />)).toBe("");
    expect(html(<Formerly />)).toBe("");
  });
  test("the +N chip of a stack does not lie over the last face", () => {
    const out = html(<FaceStack label="Team" max={1} bots={[{ name: "coder" }, { name: "tester" }]} />);
    expect(out).toContain("ml-1");
    expect(out.slice(out.indexOf("<button"))).not.toContain("margin-left");
  });
});

describe("a system notification from a person", () => {
  const g = globalThis as { Image?: unknown; document?: unknown };
  const withImage = async (decode: () => Promise<void>, run: () => Promise<void>) => {
    const before = { Image: g.Image, document: g.document };
    const drawn: number[][] = [];
    g.Image = class { src = ""; decode = decode; };
    g.document = { createElement: () => ({ getContext: () => ({ drawImage: (_i: unknown, ...at: number[]) => drawn.push(at) }), toDataURL: () => "data:image/png;base64,AA" }) };
    try {
      await run();
    } finally {
      Object.assign(g, before);
    }
    return drawn;
  };

  test("carries the still face as a 128 px PNG", async () => {
    const drawn = await withImage(async () => {}, async () => expect(await faceIcon("lena")).toBe("data:image/png;base64,AA"));
    expect(drawn).toEqual([[0, 0, 128, 128]]);
  });
  test("comes without a picture when drawing fails or takes too long", async () => {
    for (const decode of [() => Promise.reject(new Error("broken")), () => new Promise<void>(() => {})]) {
      await withImage(decode, async () => {
        const shown: NotificationOptions[] = [];
        const deps: SystemDeps = {
          front: () => false, permission: () => "granted", prefs: () => ({ popup: true, system: true, text: true }), wait: async () => {},
          storage: { getItem: () => null, setItem: () => {} }, show: (_t, o) => shown.push(o), icon: faceIcon, go: () => {},
        };
        const started = Date.now();
        expect(await notifySystem({ id: 1, threadId: 1 } as never, async () => ({ title: "lena", body: "", animal: "lena" }), deps)).toBeTrue();
        expect(shown).toHaveLength(1);
        expect(shown[0]!.icon).toBeUndefined();
        expect(Date.now() - started).toBeLessThan(1000);
      });
    }
  });
});
