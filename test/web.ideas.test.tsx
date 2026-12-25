import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { setCurrentLang as setLang } from "../src/lang/lang.ts";
import { IdeasPanel, IdeasStrip } from "../src/web/components/workspace.ideas.tsx";
import { resetSession } from "../src/web/lib/api.write.ts";
import { refreshIdeas } from "../src/web/lib/ideas.client.ts";
import { discuss, keepOver, saveLater, sentIdea, type BoxPort, type IdeaBox, type IdeaLink } from "../src/web/lib/ideas.use.ts";
import type { Idea, IdeaList } from "../src/ideas/ideas.types.ts";

// The idea list beside the message box (T-1393): nothing he typed is ever lost.

const realFetch = globalThis.fetch;
const idea = (id: string, over: Partial<Idea> = {}): Idea =>
  ({ id, project: "/p", text: `text of ${id}`, pos: 1, rev: 1, createdAt: 0, updatedAt: 0, discussedAt: null, sentUuid: null, deletedAt: null, pictures: [], ...over });

interface Call { method: string; path: string; body: Record<string, unknown>; rev: string }
let calls: Call[] = [];
/** The server's answer to a write; a number is a refusal with that status. */
let reply: (c: Call) => unknown;
beforeEach(() => {
  calls = [];
  resetSession();
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (url === "/api/session") return Response.json({ write: true, token: "t" });
    const c: Call = { method: init?.method ?? "GET", path: url, body: init?.body ? JSON.parse(String(init.body)) : {}, rev: (init?.headers as Record<string, string> | undefined)?.["If-Match"] ?? "" };
    if (c.method !== "GET") calls.push(c);
    const answer = reply(c);
    return typeof answer === "number" ? Response.json({ error: `refused ${answer}` }, { status: answer }) : Response.json(answer);
  }) as unknown as typeof fetch;
  reply = (c) => {
    if (c.method === "GET") return { open: [], discussed: [], deleted: [] };
    if (c.path.endsWith("/take")) return { text: "the old idea", rev: 3, images: [{ id: "staged-1", sha: "abc", name: "a.png" }] };
    return { idea: idea(String(c.body.id ?? "idea-0001"), { text: String(c.body.text ?? ""), rev: 2 }) };
  };
});
afterEach(() => setLang("en"));
afterAll(async () => {
  reply = () => ({ open: [], discussed: [], deleted: [] });
  await refreshIdeas("/p"); // the list is kept per project for the whole run: the next file's box would show it
  globalThis.fetch = realFetch;
});

/** A message box as the composer presents it. */
function fakeBox(text = "", link: IdeaLink | null = null) {
  const box = { text, images: [] as { id: string }[], why: null as string | null, link, replaced: 0 };
  const port: BoxPort = {
    root: "/p",
    key: `chat:${crypto.randomUUID()}`,
    read: () => ({ text: box.text, images: box.images, sig: JSON.stringify([box.text, box.images]), holds: box.text.trim() !== "" || box.images.length > 0, why: box.why }),
    replace: (next, images) => { box.text = next; box.images = images; box.replaced++; },
    link: () => box.link,
    setLink: (l) => { box.link = l; },
  };
  return { box, port };
}
const writes = () => calls.map((c) => `${c.method} ${c.path.replace("/api/ideas", "")}`);

describe("Save for later", () => {
  test("empties the box only after the server confirmed", async () => {
    const { box, port } = fakeBox("a thought");
    let emptyAtPost = true;
    const answer = reply;
    reply = (c) => { if (c.method === "POST") emptyAtPost = box.text === ""; return answer(c); };
    await saveLater(port);
    expect(emptyAtPost).toBe(false);
    expect(box.text).toBe("");
    expect(box.link).toBeNull();
    expect(calls[0]!.body).toMatchObject({ root: "/p", text: "a thought", pictures: [] });
  });

  test("a failed save keeps the box, and the retry uses the same id", async () => {
    const { box, port } = fakeBox("a thought");
    reply = () => 500;
    await expect(saveLater(port)).rejects.toThrow("500");
    await expect(saveLater(port)).rejects.toThrow("500");
    expect(box.text).toBe("a thought");
    expect(box.replaced).toBe(0);
    expect(calls[1]!.body.id).toBe(calls[0]!.body.id);
  });

  test("what he typed while it was saving stays, linked to the saved idea", async () => {
    const { box, port } = fakeBox("a thought");
    const answer = reply;
    reply = (c) => { if (c.method === "POST") box.text = "a thought, and more"; return answer(c); };
    await saveLater(port);
    expect(box.text).toBe("a thought, and more");
    expect(box.link?.id).toBe(String(calls[0]!.body.id));
  });

  test("a taken id is saved under a new one", async () => {
    const { box, port } = fakeBox("a thought");
    const answer = reply;
    reply = (c) => (c.method === "POST" && calls.length === 1 ? 409 : answer(c));
    await saveLater(port);
    expect(calls[1]!.body.id).not.toBe(calls[0]!.body.id);
    expect(box.text).toBe("");
  });

  test("409 on the loaded idea keeps both versions, his right below", async () => {
    const { box, port } = fakeBox("my version", { id: "idea-mine", rev: 1, shas: {} });
    const answer = reply;
    reply = (c) => (c.method === "PATCH" && c.body.text !== undefined ? 409 : answer(c));
    const kept = await saveLater(port);
    expect(kept?.both).toBe(true);
    expect(calls[0]!.rev).toBe("1");
    expect(calls[1]!.body).toMatchObject({ text: "my version" });
    expect(calls[2]!.body).toEqual({ after: "idea-mine" });
    expect(box.text).toBe("");
  });

  test("saving over an idea that was discussed meanwhile reopens it", async () => {
    reply = (c) => (c.method === "GET" ? {} : { idea: idea("idea-mine", { discussedAt: c.body.discussed === false ? null : 5 }) });
    await keepOver("k", "/p", "idea-mine", 1, "new text");
    expect(calls[1]!.body).toEqual({ discussed: false, deleted: false });
  });
});

describe("Discuss now", () => {
  test("saves the old text first, then loads the idea; nothing is sent", async () => {
    const { box, port } = fakeBox("half written");
    const done = await discuss(port, "idea-old1");
    expect(writes()).toEqual(["POST ", "POST /idea-old1/take"]);
    expect(calls[0]!.body.text).toBe("half written");
    expect(calls[1]!.body).toEqual({});
    expect(done.previous).toBe(String(calls[0]!.body.id));
    expect(box.text).toBe("the old idea");
    expect(box.images).toEqual([{ id: "staged-1", name: "a.png" }] as never);
    expect(box.link).toEqual({ id: "idea-old1", rev: 3, shas: { "staged-1": "abc" }, text: "the old idea" });
    expect(calls.some((c) => c.path.includes("/messages"))).toBe(false);
  });

  test("when that save fails nothing changes", async () => {
    const { box, port } = fakeBox("half written");
    reply = () => 500;
    await expect(discuss(port, "idea-old1")).rejects.toThrow();
    expect(box.text).toBe("half written");
    expect(writes()).toEqual(["POST "]);
  });

  test("when loading fails the box keeps its text, linked so it is not saved twice", async () => {
    const { box, port } = fakeBox("half written");
    const answer = reply;
    reply = (c) => (c.path.endsWith("/take") ? 403 : answer(c));
    await expect(discuss(port, "idea-old1")).rejects.toThrow("403");
    expect(box.text).toBe("half written");
    expect(box.link?.id).toBe(String(calls[0]!.body.id));
  });

  test("a box that cannot be saved is left alone", async () => {
    const { box, port } = fakeBox("half written");
    box.why = "A file is still uploading.";
    await expect(discuss(port, "idea-old1")).rejects.toThrow("uploading");
    expect(calls).toEqual([]);
  });
});

describe("Discuss now, one idea after another", () => {
  const reopened = () => calls.filter((c) => c.body.discussed === false);
  const discussed = () => {
    const answer = reply;
    reply = (c) => (c.method === "PATCH" ? { idea: idea("idea-old1", { discussedAt: c.body.discussed === false ? null : 5 }) } : answer(c));
  };

  test("an unchanged discussed idea keeps its state", async () => {
    discussed();
    const { port } = fakeBox();
    await discuss(port, "idea-old1");
    await discuss(port, "idea-old2");
    expect(reopened()).toEqual([]);
  });

  test("one whose text changed is open again", async () => {
    discussed();
    const { box, port } = fakeBox();
    await discuss(port, "idea-old1");
    box.text = "the old idea, reworked";
    await discuss(port, "idea-old2");
    expect(reopened()).toHaveLength(1);
  });

  test("the reason it gave up is in his language", async () => {
    setLang("id");
    const { box, port } = fakeBox();
    const answer = reply;
    reply = (c) => { if (c.path.endsWith("/take")) box.text += "x"; return answer(c); };
    await expect(discuss(port, "idea-old1")).rejects.toThrow("Teks di kotak terus berubah");
  });
});

describe("Send", () => {
  const sent = async (ok: unknown) => {
    const { box, port } = fakeBox("x", { id: "idea-mine", rev: 1, shas: {} });
    sentIdea(port)(ok);
    await Bun.sleep(5);
    return box;
  };

  test("a send that returns false leaves the idea open", async () => {
    await sent(false);
    expect(calls).toEqual([]);
  });

  test("an accepted send marks it discussed and lets go of the link", async () => {
    const box = await sent(undefined);
    expect(calls[0]).toMatchObject({ method: "PATCH", body: { discussed: true } });
    expect(box.link).toBeNull();
  });
});

describe("the strip", () => {
  const box = (over: Partial<IdeaBox> = {}) => ({ root: "/p", busy: false, note: null, fromIdea: false, dismiss() {}, save() {}, discuss() {}, sent: () => () => {}, ...over }) as IdeaBox;
  const list: IdeaList = { open: [idea("one"), idea("two", { masked: true })], discussed: [idea("three", { discussedAt: 1 })], deleted: [] };
  const serve = (l: IdeaList) => { reply = () => l; return refreshIdeas("/p"); };

  test("adds nothing while there are no ideas", async () => {
    await serve({ open: [], discussed: [], deleted: [] });
    expect(renderToStaticMarkup(<IdeasStrip box={box()} readOnly={false} />)).toBe("");
  });

  test.each([
    ["en", ["Ideas: </span>", "Text of one", "+1 more","Your text was saved to Ideas", "Undo", "From your ideas", "Put back"], ["Discuss now", "Edit", "Up", "Down", "Delete", "Discussed", "Privacy mode hides"]],
    ["id", ["Ide: </span>", "+1 lagi","Teks tadi disimpan ke Ide", "Batalkan", "Dari Ide", "Kembalikan"], ["Bahas sekarang", "Ubah", "Naik", "Turun", "Hapus", "Sudah dibahas", "Mode privasi"]],
  ] as const)("speaks %s", async (lang, strip, panel) => {
    setLang(lang);
    await serve(list);
    const shown = renderToStaticMarkup(<IdeasStrip box={box({ fromIdea: true, note: { kind: "swapped", previous: "one" } })} readOnly={false} />);
    for (const words of strip) expect(shown).toContain(words);
    const open = renderToStaticMarkup(<IdeasPanel list={list} box={box()} act={() => {}} readOnly={false} onDeleted={() => {}} onBoth={() => {}} />);
    for (const words of panel) expect(open).toContain(words);
    expect(open).not.toMatch(/queue|antrean/i);
  });
});
