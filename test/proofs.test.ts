import { describe, expect, test } from "bun:test";
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDb } from "../src/db/db.schema.ts";
import { callTimeoutMs, HostDownError } from "../src/host/host.client.ts";
import { readPage } from "../src/managers/transcript.read.ts";
import { PICK_TOOL } from "../src/needs/pick.types.ts";
import { decide, nodePolicyFs } from "../src/policy/policy.eval.ts";
import { addProof } from "../src/proofs/proofs.host.ts";
import { proofTools } from "../src/proofs/proofs.mcp.ts";
import { newestProof, proofsDir } from "../src/proofs/proofs.store.ts";
import { parseProof, PROOF_TOOL, type ProofShareArgs } from "../src/proofs/proofs.types.ts";
import { allowedRoots, resolveAllowed } from "../src/server/files.serve.roots.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { upsertTask } from "../src/tasks/tasks.store.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const PNG = Uint8Array.fromBase64("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAAD0lEQVR4nGP4z8DAwPAfAAcAAf+HxvgvAAAAAElFTkSuQmCC");
const MP4 = new Uint8Array([0, 0, 0, 24, ...new TextEncoder().encode("ftypisom"), 0, 0, 0, 0]);

/** A JPEG whose EXIF block says "turn it a quarter" and holds a marker standing for the camera's GPS data. */
async function exifJpeg(): Promise<Uint8Array> {
  const jpg = await new Bun.Image(PNG).jpeg().bytes();
  const text = (s: string) => [...new TextEncoder().encode(s)];
  const tiff = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
  const body = [...text("Exif\0\0"), ...tiff, ...text("SECRET-GPS")];
  return new Uint8Array([...jpg.slice(0, 2), 0xff, 0xe1, 0, body.length + 2, ...body, ...jpg.slice(2)]);
}

function rig() {
  const proj = join(realpathSync(ctx.home), "proj");
  const outside = join(realpathSync(ctx.home), "outside");
  for (const d of [join(proj, ".git"), outside]) mkdirSync(d, { recursive: true });
  for (const p of [join(proj, "after.png"), join(proj, "before.png"), join(proj, ".git", "a.png"), join(outside, "a.png")]) writeFileSync(p, PNG);
  const db = openTasksDb(join(ctx.app, "tasks", "tasks.db"));
  const task = (project: string) => upsertTask(db, { source: "manager", project, cwd: proj, title: "Fix the page" }, "owner:loopback", 1).task.id;
  const d = { db, host: { list: () => [{ id: "m1", projectKey: "p1", cwd: proj }] as never }, now: () => 5000, log: () => undefined };
  const share = (over: Partial<ProofShareArgs> = {}) => addProof(d, { managerId: "m1", task: mine, after: join(proj, "after.png"), caption: "The page", ...over });
  const mine = task("p1");
  const other = task("p2");
  const rows = () => db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM task_proofs").get()!.n;
  const files = () => (existsSync(proofsDir()) ? readdirSync(proofsDir()) : []);
  return { proj, outside, db, d, mine, other, share, rows, files };
}

describe("tasks.proof.add", () => {
  test("copies both pictures; the card's files stay when the originals go, and are served", async () => {
    const { proj, share, rows, mine, db } = rig();
    const proof = await share({ before: join(proj, "before.png") });
    expect(proof).toMatchObject({ task: mine, kind: "picture", caption: "The page" });
    expect(parseProof(JSON.stringify(proof))).toEqual(proof);
    expect(rows()).toBe(1);
    expect(newestProof(db, [mine])).toEqual(proof);
    expect(newestProof(db, [])).toBeNull();
    rmSync(join(proj, "after.png"));
    rmSync(join(proj, "before.png"));
    const roots = await allowedRoots(openDb(join(ctx.app, "sessions.db")));
    for (const f of [proof.after.file, proof.before!.file]) expect((await resolveAllowed(f, roots)).ok).toBe(true);
  });

  test("drops EXIF data and keeps the picture the right way up", async () => {
    const { proj, share } = rig();
    const bytes = await exifJpeg();
    writeFileSync(join(proj, "photo.jpg"), bytes);
    expect(new TextDecoder("latin1").decode(bytes)).toContain("SECRET-GPS");
    const stored = readFileSync((await share({ after: join(proj, "photo.jpg") })).after.file);
    expect(stored.toString("latin1")).not.toMatch(/SECRET-GPS|Exif|EXIF/);
    expect(await new Bun.Image(stored).metadata()).toMatchObject({ width: 1, height: 2, format: "webp" });
  });

  test("a video that cannot be cleaned is stored as it is and says so; it takes no `before`", async () => {
    const { proj, share } = rig();
    writeFileSync(join(proj, "run.mp4"), MP4);
    const proof = await share({ after: join(proj, "run.mp4") });
    expect(proof.kind).toBe("video");
    expect(new Uint8Array(readFileSync(proof.after.file))).toEqual(MP4);
    expect(proof.note).toContain("not removed");
    // Bytes ffmpeg cannot read: no still, and the share still goes through.
    expect([proof.poster, proof.ms]).toEqual([undefined, undefined]);
    await expect(share({ after: join(proj, "run.mp4"), before: join(proj, "before.png") })).rejects.toThrow("not with a video");
  });

  test.skipIf(!Bun.which("ffmpeg"))("a video loses its location and device metadata", async () => {
    const { proj, share } = rig();
    const path = join(proj, "phone.mp4");
    const made = Bun.spawnSync(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=32x32:d=0.2", "-metadata", "location=+12.3456+065.4321/", "-metadata", "title=SECRET-PHONE", "-pix_fmt", "yuv420p", path]);
    expect(made.exitCode).toBe(0);
    // ffmpeg writes the location into a binary `loci` box.
    for (const tag of ["loci", "SECRET-PHONE"]) expect(readFileSync(path).toString("latin1")).toContain(tag);
    const proof = await share({ after: path });
    expect(readFileSync(proof.after.file).toString("latin1")).not.toMatch(/loci|SECRET-PHONE/);
    expect(proof.note).toBeUndefined();
  });

  test.skipIf(!Bun.which("ffmpeg"))("a video gets a still and its length, kept on a retry", async () => {
    const { proj, share, files } = rig();
    const path = join(proj, "run.mp4");
    expect(Bun.spawnSync(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=32x24:d=4", "-pix_fmt", "yuv420p", path]).exitCode).toBe(0);
    const proof = await share({ after: path });
    expect(proof.ms).toBe(4000);
    expect(await new Bun.Image(readFileSync(proof.poster!)).metadata()).toMatchObject({ width: 32, height: 24, format: "webp" });
    expect(statSync(proof.poster!).mode & 0o777).toBe(0o600);
    expect(parseProof(JSON.stringify(proof))).toEqual(proof);
    expect(await share({ after: path })).toEqual(proof);
    expect(files()).toHaveLength(2);
  });

  test("the same share again within a few minutes returns the first proof", async () => {
    const { proj, share, rows, files, d } = rig();
    const before = join(proj, "before.png");
    const first = await share({ before });
    expect(await share({ before })).toEqual(first);
    expect([rows(), files().length]).toEqual([1, 2]);
    expect((await share({ before, caption: "Another" })).cmProof).not.toBe(first.cmProof);
    writeFileSync(join(proj, "after.png"), await new Bun.Image(PNG).png().bytes());
    expect((await share({ before })).cmProof).not.toBe(first.cmProof);
    d.now = () => 5000 + 6 * 60_000;
    const late = await share({ before });
    expect((await share({ before })).cmProof).toBe(late.cmProof);
    expect(rows()).toBe(4);
  });

  test("two of the same share at once store one", async () => {
    const { share, rows } = rig();
    const [a, b] = await Promise.all([share(), share()]);
    expect(a).toEqual(b);
    expect(rows()).toBe(1);
  });

  test("a GIF says its metadata stays", async () => {
    const { proj, share } = rig();
    writeFileSync(join(proj, "a.gif"), new TextEncoder().encode("GIF89a\x01\0\x01\0\0\0\0;"));
    expect((await share({ after: join(proj, "a.gif") })).note).toContain("not removed (a .gif file cannot be rewritten)");
  });

  test("a missing file is answered as missing, also when the whole proofs folder is gone", async () => {
    const { share } = rig();
    const { after } = await share();
    const db = openDb(join(ctx.app, "sessions.db"));
    rmSync(after.file);
    expect(await resolveAllowed(after.file, await allowedRoots(db))).toMatchObject({ ok: false, status: 404 });
    rmSync(proofsDir(), { recursive: true });
    expect(await resolveAllowed(after.file, await allowedRoots(db))).toMatchObject({ ok: false, status: 404 });
  });

  test("the caption is redacted", async () => {
    const { share } = rig();
    const token = `ghp_${"a1B2".repeat(9)}`;
    expect((await share({ caption: `Key ${token} shown` })).caption).not.toContain(token);
  });

  test("refuses links, secret and outside paths, SVG, HTML, wrong content and foreign tasks, leaving nothing behind", async () => {
    const { proj, outside, share, rows, files, other } = rig();
    symlinkSync(join(proj, "after.png"), join(proj, "link.png"));
    linkSync(join(outside, "a.png"), join(proj, "hard.png"));
    writeFileSync(join(proj, "a.svg"), "<svg/>");
    writeFileSync(join(proj, "a.html"), "<p>");
    writeFileSync(join(proj, "fake.png"), "<svg onload=alert(1)/>");
    const bad = [join(proj, "link.png"), join(proj, "hard.png"), join(proj, ".git", "a.png"), join(outside, "a.png"), join(proj, "a.svg"), join(proj, "a.html"), join(proj, "fake.png"), "after.png"];
    for (const after of bad) await expect(share({ after })).rejects.toThrow("refused");
    await expect(share({ before: join(outside, "a.png") })).rejects.toThrow("refused");
    await expect(share({ task: other })).rejects.toThrow("another project");
    await expect(share({ managerId: "nobody" })).rejects.toThrow("no manager");
    expect(rows()).toBe(0);
    expect(files()).toEqual([]);
  });

  test("a row that cannot be written leaves no file", async () => {
    const { proj, share, files, db } = rig();
    db.run("DROP TABLE task_proofs");
    await expect(share({ before: join(proj, "before.png") })).rejects.toThrow("Nothing was shared");
    expect(files()).toEqual([]);
  });
});

test("proof_share answers with the proof as one JSON line", async () => {
  const proof = { cmProof: 1, task: 2, kind: "picture", caption: "x", after: { file: "/a.webp", at: 1 } };
  const sent: unknown[] = [];
  const [tool] = proofTools({ managerId: "m1", call: async (r) => (sent.push(r), proof) });
  const res = await tool!.handler({ task: 2, after: "/a.png", caption: "x" });
  expect(res.content[0]).toEqual({ type: "text", text: JSON.stringify(proof) });
  expect(sent).toEqual([{ verb: "tasks.proof.add", args: { managerId: "m1", task: 2, after: "/a.png", caption: "x" } }]);
  expect((await tool!.handler({ task: 2, caption: "x" })).isError).toBe(true);
});

test("a lost reply is not reported as nothing shared, and the host is given longer than ffmpeg", async () => {
  const [tool] = proofTools({ managerId: "m1", call: async () => { throw new HostDownError('claude-manager host did not answer "tasks.proof.add"'); } });
  const res = await tool!.handler({ task: 2, after: "/a.png", caption: "x" });
  const said = JSON.stringify(res.content);
  expect(res.isError).toBe(true);
  expect(said).toContain("not known whether the proof was shared");
  expect(said).not.toContain("Nothing was shared");
  expect(callTimeoutMs({ verb: "tasks.proof.add", args: {} } as never)).toBeGreaterThan(2 * 60_000);
});

test("a worker is refused, the manager is not", () => {
  const input = { hook_event_name: "PreToolUse", tool_name: PROOF_TOOL, tool_input: {}, cwd: "/tmp" };
  for (const protect of ["off", "ask"] as const) {
    const snap = snapshotFor(protect);
    expect(decide({ ...input, agent_id: "a1", agent_type: "coder" }, snap, nodePolicyFs)).toMatchObject({ decision: "deny", rule: "worker:proof" });
    expect(decide(input, snap, nodePolicyFs).rule).not.toBe("worker:proof");
  }
});

test("only an attended manager makes or changes a schedule: tools, command line and API", () => {
  const hook = (tool_name: string, tool_input: object) => ({ hook_event_name: "PreToolUse", tool_name, tool_input, cwd: "/tmp" });
  const bash = (command: string) => hook("Bash", { command });
  const worker = { agent_id: "a1", agent_type: "coder" };
  const scheduled = { CLAUDE_MANAGER_UNATTENDED: "1" };
  const writes = [
    hook("mcp__cm__job_add", { sentence: "x" }),
    hook("mcp__cm__app_change", { op: "jobs.add" }),
    hook("mcp__cm__app_change", { op: "jobs.create", input: {} }),
    ...[
      'claude-manager jobs ask "every day at 7 send news"', 'cd /tmp && claude-manager jobs --json ask "x"',
      "claude-manager jobs add x --every 15m --telegram hi", 'claude-manager jobs add coder "ask"', "claude-manager jobs edit j1 --at 09:00",
      "claude-manager jobs run j1", "claude-manager jobs pause j1", "claude-manager jobs resume j1", "claude-manager jobs extend j1",
      "claude-manager jobs rm j1", "cd /x && claude-manager jobs add coder --every 1h --brief y", "bun src/cli.ts jobs add coder --loop --brief y",
      "claude-manager app change jobs.edit --id j1", "claude-manager app change --dry-run jobs.rm",
      'curl -X POST http://127.0.0.1:5759/api/jobs -d "{}"',
      // a script the command hands to a shell
      "bash <<'E'\nclaude-manager jobs rm j1\nE", "bash <<< 'claude-manager jobs rm j1'", "trap 'claude-manager jobs rm j1' EXIT", "find . -maxdepth 0 -exec sh -c 'claude-manager jobs rm j1' \\;",
    ].map(bash),
    hook("PowerShell", { command: "claude-manager jobs add coder --every 1h --brief y" }),
  ];
  const reads = [
    hook("mcp__cm__job_list", {}), hook("mcp__cm__job_report", { runId: "r1" }), hook("mcp__cm__app_change", { op: "jobs.list" }),
    ...[
      "claude-manager jobs list", "claude-manager jobs show j1", "claude-manager jobs runs j1", "claude-manager jobs report r1",
      'grep "jobs ask" docs', 'grep -r "claude-manager jobs add" docs', 'git commit -m "feat: claude-manager jobs edit"', "curl http://127.0.0.1:5759/api/jobs",
      "cat > x.md <<'E'\nclaude-manager jobs rm j1\nE", "git commit -F - <<'E'\nclaude-manager jobs rm j1\nE", "bash <<'E'\nbun test\ngit status\nclaude-manager jobs list\nE",
    ].map(bash),
  ];
  for (const protect of ["off", "ask"] as const) {
    const run = (input: object, env = {}) => decide(input, snapshotFor(protect), nodePolicyFs, env);
    for (const input of writes) {
      expect(run({ ...input, ...worker })).toMatchObject({ decision: "deny", rule: "worker:job-add", reason: expect.stringContaining("make or change schedules") });
      expect(String(run(input).rule)).not.toEndWith(":job-add");
      for (const who of [{}, worker]) {
        expect(run({ ...input, ...who }, scheduled)).toMatchObject({ decision: "deny", rule: "unattended:job-add", reason: expect.stringContaining("name it in your job report") });
      }
    }
    for (const input of reads) {
      for (const [who, env] of [[worker, {}], [{}, scheduled]] as const) {
        expect(String(run({ ...input, ...who }, env).rule)).not.toEndWith(":job-add");
      }
    }
  }
});

test("a reloaded chat keeps the line of a choice with pictures on its step", () => {
  const line = JSON.stringify({ cmPick: 3, question: "Which?", options: [{ label: "A", file: "/a.webp" }, { label: "B", file: "/b.webp" }], note: "n" });
  const use = (id: string, name: string) => ({ type: "tool_use", id, name, input: {} });
  const result = (id: string, text: string) => ({ type: "user", uuid: `r-${id}`, toolUseResult: {}, message: { content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }] }] } });
  const path = join(ctx.home, "00000000-0000-4000-8000-000000000001.jsonl");
  const rows = [{ type: "assistant", uuid: "a1", message: { content: [use("t1", PICK_TOOL), use("t2", "Bash")] } }, result("t1", line), result("t2", line)];
  writeFileSync(path, rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
  const [t1, t2] = readPage(path, { showUserText: true }).items[0]!.steps!;
  expect(t1!.preview).toBe(line);
  expect(t2!.preview).toBeUndefined();
});

test("a reloaded chat keeps the proof line on its step, and no other result text", () => {
  const line = JSON.stringify({ cmProof: 1, task: 2, kind: "picture", caption: "x", after: { file: "/a.webp", at: 1 } });
  const use = (id: string, name: string) => ({ type: "tool_use", id, name, input: {} });
  const result = (id: string, text: string) => ({ type: "user", uuid: `r-${id}`, toolUseResult: {}, message: { content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text }] }] } });
  const path = join(ctx.home, "00000000-0000-4000-8000-000000000000.jsonl");
  const rows = [{ type: "assistant", uuid: "a1", message: { content: [use("t1", PROOF_TOOL), use("t2", "Bash")] } }, result("t1", line), result("t2", line)];
  writeFileSync(path, rows.map((r) => `${JSON.stringify(r)}\n`).join(""));
  const [t1, t2] = readPage(path, { showUserText: true }).items[0]!.steps!;
  expect(t1!.preview).toBe(line);
  expect(t2!.preview).toBeUndefined();
});
