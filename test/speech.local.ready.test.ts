import { expect, test } from "bun:test";
import type { LocalSet } from "../src/speech/local/local.pins.ts";
import { createLocalFiles, fetchInUse, localFiles, notHereYet, setOf } from "../src/speech/local/local.ready.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import { useTempHome } from "./test.home.ts";

// Fetching the files of "This computer" in the background. Nothing is downloaded: the disk and the download are made up.

useTempHome();

function rig() {
  const r = { asked: [] as LocalSet[], here: new Set<LocalSet>(), clock: 0, logs: [] as string[], answer: async (_set: LocalSet): Promise<void> => {} };
  const files = createLocalFiles({
    now: () => r.clock,
    readyFiles: (set) => (r.here.has(set) ? {} : null),
    ensureFiles: async (set) => {
      r.asked.push(set);
      await r.answer(set);
      r.here.add(set);
    },
    fetchState: (set) => ({ state: r.here.has(set) ? "ready" : "missing", done: 0, total: 1 }),
  });
  return { r, files, log: (l: string) => void r.logs.push(l) };
}
const row = (over: Partial<UsageRow>): UsageRow => ({ at: "2026-12-29T10:00:00Z", id: "openrouter", role: "listen", ok: true, usd: 0, ...over });

test("the set a role and a language need", () => {
  expect(["id", "ms", "en", "es", "it", "pt", "fr"].map((l) => setOf("listen", l))).toEqual(["listen", "listen", "listen-en", "listen-en", "listen-en", "listen-en", null]);
  expect(setOf("speak", "fr")).toBe("speak");
  expect(["id", "fr", ""].map((l) => setOf("voice", l))).toEqual(["voice", "voice", "voice"]);
});

test("twenty calls at once are one download per set", async () => {
  const { r, files } = rig();
  for (let i = 0; i < 20; i++) {
    files.fetch("listen", i % 2 ? "id" : "ms");
    files.fetch("speak", "id");
  }
  expect(r.asked).toEqual(["listen", "speak"]);
  await Bun.sleep(1);
  files.fetch("listen", "id");
  expect(r.asked).toHaveLength(2);
  expect(files.here("listen", "ms")).toBe(true);
});

test("a failed fetch throws nothing, is logged, and is tried again after ten minutes only", async () => {
  const { r, files, log } = rig();
  r.answer = async () => { throw new Error("no internet"); };
  files.fetch("listen", "id", log);
  await Bun.sleep(1);
  expect(r.logs).toEqual(["speech: the listen files of this computer were not fetched: no internet"]);
  r.clock = 10 * 60_000 - 1;
  files.fetch("listen", "id", log);
  expect(r.asked).toHaveLength(1);
  r.clock++;
  r.answer = async () => {};
  files.fetch("listen", "id", log);
  await Bun.sleep(1);
  expect(files.here("listen", "id")).toBe(true);
});

test("the owner's own ask doesn't wait those ten minutes, and it reads as fetching from the first moment", async () => {
  const { r, files } = rig();
  expect(files.state("listen", "id").state).toBe("missing");
  r.answer = async () => { throw new Error("no internet"); };
  files.fetch("listen", "id");
  await Bun.sleep(1);
  r.answer = async () => {};
  files.fetch("listen", "id", undefined, true);
  files.fetch("listen", "id", undefined, true);
  expect(r.asked).toEqual(["listen", "listen"]);
  expect([files.state("listen", "id"), files.state("speak", "id").state]).toEqual([{ state: "fetching", done: 0, total: 1 }, "missing"]);
  await Bun.sleep(1);
  expect(files.state("listen", "id").state).toBe("ready");
});

test("the process's own one refuses to download under bun test", async () => {
  const logs: string[] = [];
  localFiles.fetch("speak", "id", (l) => logs.push(l));
  await Bun.sleep(1);
  expect(logs.join()).toContain("nothing is downloaded there");
});

test("what the owner reads", () => {
  expect(notHereYet("listen", { state: "fetching", done: 41_900_000, total: 129_000_000 })).toBe("This computer is fetching its listening files: 41 of 129 MB done. Try again in a moment.");
  expect(notHereYet("speak", { state: "missing", done: 0, total: 145_000_000 })).toBe("This computer is fetching its speaking files: 0 of 145 MB done. Try again in a moment.");
  expect(notHereYet("speak", { state: "failed", done: 0, total: 1, why: "Less than 1 GB is free." })).toBe("This computer can't speak yet. Less than 1 GB is free.");
});

test("only real use fetches: a try in Settings is none, a recording is", () => {
  const sets = (rows: UsageRow[], lang = "id") => {
    const { r, files } = rig();
    fetchInUse(rows, lang, files);
    return r.asked;
  };
  expect(sets([])).toEqual([]);
  expect(sets([row({ try: true }), row({ role: "speak", try: true }), row({ role: "live" })])).toEqual([]);
  expect(sets([row({})])).toEqual(["listen", "listen-en"]);
  expect(sets([row({ try: true, rec: true })], "en")).toEqual(["listen-en"]);
  expect(sets([row({ role: "speak" })])).toEqual(["speak"]);
  expect(sets([row({})], "fr")).toEqual([]);
});
