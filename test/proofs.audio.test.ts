import { describe, expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { maskText } from "../src/claude/secret.mask.ts";
import { addProof } from "../src/proofs/proofs.host.ts";
import { proofLine, proofTools } from "../src/proofs/proofs.mcp.ts";
import { addProofsTable, newestProof, proofsDir } from "../src/proofs/proofs.store.ts";
import { parseProof, type Proof, type ProofShareArgs } from "../src/proofs/proofs.types.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { upsertTask } from "../src/tasks/tasks.store.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const noFfmpeg = !Bun.which("ffmpeg");
/** Only its first bytes are right: ffmpeg cannot read it. */
const FAKE_MP3 = new Uint8Array([...new TextEncoder().encode("ID3"), 4, 0, 0, 0, 0, 0, 0, 1, 2, 3]);
const SILENT = "k".repeat(48);

function rig() {
  const proj = join(realpathSync(ctx.home), "proj");
  mkdirSync(proj, { recursive: true });
  const db = openTasksDb(join(ctx.app, "tasks", "tasks.db"));
  const task = upsertTask(db, { source: "manager", project: "p1", cwd: proj, title: "Fix the voice" }, "owner:loopback", 1).task.id;
  const d = { db, host: { list: () => [{ id: "m1", projectKey: "p1", cwd: proj }] as never }, now: () => 5000, log: () => undefined };
  const share = (over: Partial<ProofShareArgs>) => addProof(d, { managerId: "m1", task, caption: "The voice", ...over });
  const rows = () => db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM task_proofs").get()!.n;
  const files = () => (existsSync(proofsDir()) ? readdirSync(proofsDir()) : []);
  const file = (name: string, bytes: Uint8Array | string = FAKE_MP3) => {
    writeFileSync(join(proj, name), bytes);
    return join(proj, name);
  };
  /** A test sound made by ffmpeg; `more` are its output options. */
  const sine = (name: string, seconds = 1, more: string[] = [], source = `sine=frequency=440:duration=${seconds}`) => {
    const path = join(proj, name);
    const made = Bun.spawnSync(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", source, ...more, path]);
    expect([made.exitCode, made.stderr.toString()]).toEqual([0, ""]);
    return path;
  };
  return { proj, db, task, share, rows, files, file, sine };
}

const tags = ["title", "artist", "location"].flatMap((k) => ["-metadata", `${k}=SECRET-${k}`]);
const leaks = (path: string) => readFileSync(path).toString("latin1").match(/SECRET-\w+/g);

describe("a sound as proof", () => {
  test.skipIf(noFfmpeg)("one mp3: one track with its length and wave, without its metadata; a retry gets it again", async () => {
    const { share, sine, files, rows, db, task } = rig();
    const path = sine("say.mp3", 2, tags);
    expect(leaks(path)).not.toBeNull();
    const proof = await share({ after: path });
    expect(proof.kind).toBe("audio");
    expect(proof.tracks).toHaveLength(1);
    const [track] = proof.tracks!;
    expect(track!.file).toEndWith(".mp3");
    expect(track!.file).toBe(proof.after.file);
    expect(track!.title).toBeUndefined();
    expect(track!.ms).toBeGreaterThan(1900);
    expect(track!.ms).toBeLessThan(2200);
    expect(track!.wave).toMatch(/^[k-t]{48}$/);
    expect(track!.wave).toContain("t");
    expect(proof.note).toBeUndefined();
    expect(leaks(track!.file)).toBeNull();
    expect(parseProof(proofLine(proof))).toEqual(proof);
    expect(newestProof(db, [task])).toEqual(proof);
    expect(await share({ after: path })).toEqual(proof);
    expect([rows(), files().length]).toEqual([1, 1]);
  });

  test.skipIf(noFfmpeg)("several with titles keep their order; wav and flac become m4a, ogg and aac are handled", async () => {
    const { share, sine, rows } = rig();
    const tracks = [
      { file: sine("now.wav", 1, tags), title: "  Suara sekarang " },
      { file: sine("new.m4a", 1, tags), title: "Suara baru" },
      { file: sine("c.flac", 1, tags), title: "Flac" },
      { file: sine("d.ogg", 1, ["-c:a", "flac", ...tags]), title: "Ogg" },
      { file: sine("e.aac", 1), title: "Aac" },
    ];
    const proof = await share({ tracks });
    expect(proof.tracks!.map((t) => [t.title, t.file.slice(t.file.lastIndexOf("."))])).toEqual([
      ["Suara sekarang", ".m4a"], ["Suara baru", ".m4a"], ["Flac", ".m4a"], ["Ogg", ".ogg"], ["Aac", ".m4a"],
    ]);
    expect(proof.after.file).toBe(proof.tracks![0]!.file);
    for (const t of proof.tracks!) expect(leaks(t.file)).toBeNull();
    expect(proof.note).toBeUndefined();
    const line = proofLine(proof);
    expect(line.length).toBeLessThanOrEqual(2000);
    expect(maskText(line).text).toBe(line);
    expect(parseProof(line)!.tracks!.map((t) => t.title)).toEqual(proof.tracks!.map((t) => t.title));
    // Another title is another share.
    expect((await share({ tracks: [{ ...tracks[0]!, title: "Lama" }, ...tracks.slice(1)] })).cmProof).not.toBe(proof.cmProof);
    expect(rows()).toBe(2);
  });

  test.skipIf(noFfmpeg)("a cover picture is left out, and a silent sound is all `k`, which masking leaves alone", async () => {
    const { share, sine, proj } = rig();
    const cover = join(proj, "cover.png");
    expect(Bun.spawnSync(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=red:s=16x16", "-frames:v", "1", cover]).exitCode).toBe(0);
    const path = join(proj, "art.mp3");
    const made = Bun.spawnSync(["ffmpeg", "-v", "error", "-i", sine("plain.mp3"), "-i", cover, "-map", "0:a", "-map", "1:v", "-c", "copy", "-disposition:v", "attached_pic", path]);
    expect(made.exitCode).toBe(0);
    expect(readFileSync(path).toString("latin1")).toContain("PNG");
    expect(readFileSync((await share({ after: path })).after.file).toString("latin1")).not.toContain("PNG");
    const silent = await share({ after: sine("quiet.wav", 1, ["-t", "1"], "anullsrc=r=8000:cl=mono") });
    expect(silent.tracks![0]!.wave).toBe(SILENT);
    const line = proofLine(silent);
    expect(maskText(line).text).toBe(line);
    expect(maskText(line, { prose: true }).text).toBe(line);
    for (const prose of [false, true]) expect(maskText(SILENT, { prose }).text).toBe(SILENT);
    expect(parseProof(line)).toEqual(silent);
  });

  test.skipIf(noFfmpeg)("the wave is linear: half as loud is drawn about half as high", async () => {
    const { share, sine } = rig();
    const wave = (await share({ after: sine("half.wav", 2, ["-af", "volume=0.5:enable='gte(t,1)'"]) })).tracks![0]!.wave!;
    expect(wave.slice(0, 23)).toBe("t".repeat(23));
    expect(wave.slice(25)).toMatch(/^[op]{23}$/);
  });

  test.skipIf(noFfmpeg)("an mp4 is stored with its index first", async () => {
    const { share, proj } = rig();
    const path = join(proj, "run.mp4");
    expect(Bun.spawnSync(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=32x24:d=1", "-pix_fmt", "yuv420p", path]).exitCode).toBe(0);
    const order = (p: string) => readFileSync(p).indexOf("moov") - readFileSync(p).indexOf("mdat");
    expect(order(path)).toBeGreaterThan(0);
    expect(order((await share({ after: path })).after.file)).toBeLessThan(0);
  });

  test("without ffmpeg the file is stored as it came, with a note and no length or wave", async () => {
    const { share, file } = rig();
    const which = spyOn(Bun, "which").mockReturnValue(null);
    try {
      const proof = await share({ after: file("a.mp3") });
      expect(new Uint8Array(readFileSync(proof.after.file))).toEqual(FAKE_MP3);
      expect(proof.tracks).toEqual([{ file: proof.after.file, at: proof.after.at }]);
      expect(proof.note).toContain("no ffmpeg");
    } finally {
      which.mockRestore();
    }
  });

  test.skipIf(noFfmpeg)("a file that holds no playable sound is refused, alone or beside a good one", async () => {
    const { share, file, sine, files, rows } = rig();
    const junk = file("a.mp3");
    const refusal = "a.mp3 holds no sound that can be played. Nothing was shared.";
    await expect(share({ after: junk })).rejects.toThrow(refusal);
    await expect(share({ tracks: [{ file: sine("good.wav"), title: "Good" }, { file: junk, title: "Junk" }] })).rejects.toThrow(refusal);
    expect([rows(), files()]).toEqual([0, []]);
  });

  test("refuses wrong lists, titles and mixes in one plain sentence, storing nothing", async () => {
    const { share, file, files, rows } = rig();
    const a = file("a.mp3");
    const one = { file: a, title: "A" };
    const bad: Partial<ProofShareArgs>[] = [
      { tracks: Array.from({ length: 6 }, () => one) }, { tracks: [] }, { tracks: [{ file: a, title: "x".repeat(41) }] },
      { tracks: [one, { file: a }] }, { tracks: [one, { file: a, title: "   " }] }, { tracks: [{ file: file("a.png") }] },
      { tracks: [one], after: a }, { after: a, before: file("b.png") }, { after: a, area: { x: 0, y: 0, width: 50, height: 50 } }, {},
    ];
    for (const over of bad) await expect(share(over)).rejects.toThrow(/^[^\n]+ Nothing was shared\.$/);
    expect([rows(), files()]).toEqual([0, []]);
  });

  test("refuses other content under a sound's name, and one missing file stores nothing", async () => {
    const { share, file, files, rows, proj } = rig();
    const png = Uint8Array.fromBase64("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf+HxvgvAAAAAElFTkSuQmCC");
    const bad = [file("text.mp3", "hello there"), file("p.wav", png), file("list.mp3", "#EXTM3U\n/etc/hosts\n"), file("t.aac", "plain"), file("t.flac", "plain"), file("t.ogg", "plain"), file("t.m4a", "plain")];
    for (const after of bad) await expect(share({ after })).rejects.toThrow("refused");
    const a = file("a.mp3");
    await expect(share({ tracks: [{ file: a, title: "A" }, { file: join(proj, "gone.mp3"), title: "B" }, { file: a, title: "C" }] })).rejects.toThrow("refused");
    expect([rows(), files()]).toEqual([0, []]);
  });

  test.skipIf(noFfmpeg)("a damaged tracks column drops the tracks without failing", async () => {
    const { share, sine, db, task } = rig();
    await share({ after: sine("a.mp3") });
    db.run("UPDATE task_proofs SET tracks = '{oops'");
    const proof = newestProof(db, [task])!;
    expect([proof.kind, proof.tracks]).toEqual(["audio", undefined]);
  });
});

test("the result line drops the waves when it would be cut, and the proof still reads", () => {
  const long = `/Users/${"x".repeat(120)}/.claude-manager/proofs/12-0b8f3c1e-1111-4222-8333-944455556666.m4a`;
  const tracks = Array.from({ length: 5 }, (_, i) => ({ file: long, at: 1_800_000_000_000, title: `${i}${"t".repeat(39)}`, ms: 123_456, wave: SILENT }));
  const proof: Proof = { cmProof: 1, task: 12, kind: "audio", caption: "kata ".repeat(40), after: { file: long, at: 1_800_000_000_000 }, tracks };
  const line = proofLine(proof);
  expect(line.length).toBeLessThanOrEqual(2000);
  expect(maskText(line).text).toBe(line);
  expect(parseProof(line)!.tracks).toEqual(tracks.map(({ wave: _, ...t }) => t));
});

test("a line with a broken track is no proof", () => {
  const ok = { file: "/a.m4a", at: 1, ms: 0, wave: SILENT };
  const line = (tracks: unknown) => JSON.stringify({ cmProof: 1, task: 2, kind: "audio", caption: "x", after: { file: "/a.m4a", at: 1 }, tracks });
  expect(parseProof(line([ok]))).not.toBeNull();
  for (const tracks of [undefined, [], Array(6).fill(ok), [{ ...ok, wave: "klm" }], [{ ...ok, wave: "a".repeat(48) }], [{ ...ok, wave: "u".repeat(48) }], [{ ...ok, ms: -1 }], [{ ...ok, title: 3 }], [{ at: 1 }]]) {
    expect(parseProof(line(tracks))).toBeNull();
  }
});

test("proof_share hands `tracks` to the host", async () => {
  const sent: unknown[] = [];
  const [tool] = proofTools({ managerId: "m1", call: async (r) => (sent.push(r), { cmProof: 1 }) });
  const tracks = [{ file: "/a.mp3", title: "A" }];
  expect((await tool!.handler({ task: 2, tracks, caption: "x" })).isError).toBeUndefined();
  expect(sent).toEqual([{ verb: "tasks.proof.add", args: { managerId: "m1", task: 2, tracks, caption: "x" } }]);
});

test("an older table without the column opens, its proofs unchanged", () => {
  rmSync(join(ctx.app, "old.db"), { force: true });
  mkdirSync(ctx.app, { recursive: true });
  const db = new Database(join(ctx.app, "old.db"));
  db.run(`CREATE TABLE task_proofs(id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL, manager_id TEXT NOT NULL, kind TEXT NOT NULL, caption TEXT NOT NULL,
    before_file TEXT, before_at INTEGER, before_from TEXT, after_file TEXT, after_at INTEGER, page TEXT, width INTEGER, height INTEGER, bytes INTEGER NOT NULL, at INTEGER NOT NULL,
    source TEXT, poster_file TEXT, ms INTEGER, part INTEGER)`);
  db.run("INSERT INTO task_proofs (task_id, manager_id, kind, caption, after_file, after_at, bytes, at) VALUES (1, 'm1', 'picture', 'old', '/a.webp', 2, 3, 4)");
  addProofsTable(db);
  addProofsTable(db);
  expect(newestProof(db, [1])).toEqual({ cmProof: 1, task: 1, kind: "picture", caption: "old", after: { file: "/a.webp", at: 2 } });
});
