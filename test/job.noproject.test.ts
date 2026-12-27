import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { appDir, home } from "../src/app.paths.ts";
import type { OneshotRun } from "../src/claude/claude.oneshot.ts";
import { centralDir, isCentralFolder, runFolder, withoutCentral } from "../src/jobs/job.central.ts";
import { readSentence } from "../src/jobs/job.read.ts";
import { checksOf, type ReadyProbe } from "../src/jobs/job.ready.ts";
import { createJob, editJob, jobsFile } from "../src/jobs/job.store.ts";
import { addOpenedFolder } from "../src/claude/projects.opened.ts";
import { openDb } from "../src/db/db.schema.ts";
import { claudeSettingsModule } from "../src/server/claude.settings.api.ts";
import { jobsModule } from "../src/server/jobs.api.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const NOW = new Date("2026-12-27T07:00:00Z");
const SENTENCE = "setiap pagi cari berita tentang ai terbaru lalu kirimkan ke telegram";
const probe: ReadyProbe = { claude: async () => true, telegram: () => true, folder: (p) => !p.includes("xyz") && !!p };

const read = (sentence: string, project: string | null | undefined,folders: string[], needs = ["web", "project"]) => {
  const answer = { kind: "job", title: "Berita AI terbaru", schedule: { at: "07:00" }, deliver: "telegram", needs, project };
  let stdin = "";
  const run: OneshotRun = async (_argv, o) => {
    stdin = o.stdin;
    return { code: 0, stdout: JSON.stringify({ structured_output: answer, total_cost_usd: 0.001 }), stderr: "" };
  };
  return readSentence(sentence, { folders, probe, run, now: NOW, tz: "Asia/Jakarta" }).then((out) => ({ ...out, reading: out.reading as Record<string, any>, stdin }));
};
const own = () => join(home(), "work", "central");
const makeCentral = () => mkdirSync(centralDir(), { recursive: true });
const NO_PROJECT = ["claude", "web", "telegram"] as const;

describe("reading a sentence", () => {
  test("case 1: Central's folder is not offered, and its name is no project", async () => {
    makeCentral();
    const out = await read(SENTENCE, "central", [centralDir(), "/tmp/work/shop"]);
    expect(out.stdin).toContain('Known project names: ["shop"]');
    expect(out.reading).toMatchObject({ project: "", needs: ["web"] });
    expect(out.reading.note).toBeUndefined();
    expect(out.checks.map((c) => c.need)).toEqual([...NO_PROJECT]);
  });

  test("case 2: a known project the sentence never mentions is dropped", async () => {
    const out = await read(SENTENCE, "shop", ["/tmp/work/shop"]);
    expect(out.reading).toMatchObject({ project: "", needs: ["web"] });
    expect(out.checks.map((c) => c.need)).toEqual([...NO_PROJECT]);
  });

  test("case 3: a named project is kept, one word of its name being enough", async () => {
    for (const sentence of ["tiap Senin rangkum perubahan di claude-manager", "tiap Senin rangkum perubahan di Manager"]) {
      const out = await read(sentence, "claude-manager", ["/tmp/work/claude-manager"]);
      expect(out.reading.project).toBe("/tmp/work/claude-manager");
      expect(out.checks).toContainEqual({ need: "project", ok: true, name: "claude-manager" });
    }
  });

  test("case 4: a named project that does not exist is still said to be missing", async () => {
    const out = await read("tiap pagi cek build di proyek xyz", "xyz", ["/tmp/work/shop"]);
    expect(out.reading.project).toBe("");
    expect(out.checks).toContainEqual({ need: "project", ok: false, name: "xyz" });
  });

  test("case 5: the owner's own folder called central is a normal project", async () => {
    makeCentral();
    mkdirSync(own(), { recursive: true });
    const out = await read("tiap pagi rangkum perubahan di central", "central", [centralDir(), own()]);
    expect(out.stdin).toContain('Known project names: ["central"]');
    expect(out.reading.project).toBe(own());
  });

  test("Central named by the owner with no project of that name: no missing-project line", async () => {
    makeCentral();
    const out = await read("tiap pagi minta central cari berita", "Central", [centralDir()]);
    expect(out.reading).toMatchObject({ project: "", needs: ["web"] });
    expect(out.checks.map((c) => c.need)).toEqual([...NO_PROJECT]);
  });

  test("a short project name the sentence says is kept", async () => {
    for (const [sentence, name] of [["cek proyek ui tiap pagi", "ui"], ["cek my-ui tiap pagi", "my-ui"]] as const) {
      const out = await read(sentence, name, [`/tmp/work/${name}`]);
      expect(out.reading.project).toBe(`/tmp/work/${name}`);
      expect(out.checks).toContainEqual({ need: "project", ok: true, name });
    }
  });

  test("a short project name the sentence never says is dropped, inside another word too", async () => {
    for (const sentence of ["cari berita setiap pagi", "cari berita buih setiap pagi"]) {
      const out = await read(sentence, "ui", ["/tmp/work/ui"]);
      expect(out.reading).toMatchObject({ project: "", needs: ["web"] });
      expect(out.checks.map((c) => c.need)).toEqual([...NO_PROJECT]);
    }
  });

  test("a project need with no project name is dropped: no missing-project check", async () => {
    for (const none of [undefined, null, ""]) {
      const out = await read(SENTENCE, none, ["/tmp/work/shop"]);
      expect(out.reading).toMatchObject({ project: "", needs: ["web"] });
      expect(out.checks.map((c) => c.need)).toEqual([...NO_PROJECT]);
    }
    expect((await read(SENTENCE, "", ["/tmp/work/shop"], ["project"])).reading.needs).toEqual([]);
  });

  test("a named, known project is needed once, also when the model did not say so", async () => {
    for (const needs of [["web", "project", "project"], ["web"]]) {
      const out = await read("tiap pagi cek build di shop", "shop", ["/tmp/work/shop"], needs);
      expect(out.reading.needs).toEqual(["web", "project"]);
    }
  });
});

describe("Central's folder", () => {
  test("is told by its real path, through a link too", () => {
    makeCentral();
    const link = join(appDir(), "link");
    symlinkSync(centralDir(), link);
    expect([isCentralFolder(link), isCentralFolder(`${centralDir()}/`)]).toEqual([true, true]);
    expect([isCentralFolder(own()), isCentralFolder(""), isCentralFolder(undefined)]).toEqual([false, false, false]);
  });

  test("a run without a project gets it, made when missing; a project keeps its folder", () => {
    expect(existsSync(centralDir())).toBe(false);
    expect(runFolder("")).toBe(centralDir());
    expect(existsSync(centralDir())).toBe(true);
    expect(runFolder(own())).toBe(own());
  });

  test("a job saved with it has no project, and no project check", async () => {
    makeCentral();
    expect(withoutCentral({ project: centralDir(), needs: ["web", "project"] })).toEqual({ project: "", needs: ["web"] });
    expect((await checksOf({ deliver: "app", needs: ["project"], project: centralDir() }, probe)).map((c) => c.need)).toEqual(["claude"]);
  });
});

describe("saving without a project", () => {
  const input = { agent: "coder", project: "", brief: "cek berita", schedule: { at: "07:00", tz: "UTC" } };

  test("cases 6 and 7: an agent task, a loop and a Telegram message are saved", async () => {
    expect((await createJob({ ...input, type: "schedule" }, "owner", NOW)).project).toBe("");
    expect((await createJob({ ...input, type: "loop", schedule: undefined, loop: { checkCmd: "true" } }, "owner", NOW)).project).toBe("");
    expect((await createJob({ ...input, type: "telegram", agent: "" }, "owner", NOW)).project).toBe("");
  });

  test("Central's folder given as the project is stored as none", async () => {
    makeCentral();
    expect((await createJob({ ...input, type: "schedule", project: centralDir() }, "owner", NOW)).project).toBe("");
  });

  test("case 8: an edit that changes nothing keeps the project", async () => {
    mkdirSync(own(), { recursive: true });
    const job = await createJob({ ...input, type: "schedule", project: own() }, "owner", NOW);
    expect((await editJob(job.id, {}, "owner", NOW)).project).toBe(job.project);
    expect(job.project).toBe(own());
  });
});

describe("what the schedule screens get", () => {
  const db = () => openDb(join(appDir(), "data.db"));

  test("the project list marks Central's folder, and only it", async () => {
    makeCentral();
    mkdirSync(own(), { recursive: true });
    addOpenedFolder(centralDir());
    addOpenedFolder(own());
    const res = await claudeSettingsModule.read(db(), new URL("http://x/api/claude/projects"));
    const rows = (await res!.json()) as { central?: boolean }[];
    expect(rows.filter((r) => r.central)).toHaveLength(1);
    expect(rows).toHaveLength(2);
  });

  test("a job saved with Central's folder is shown as having no project", async () => {
    makeCentral();
    const job = await createJob({ type: "ask", agent: "", project: own(), brief: "cek", title: "Cek berita", needs: ["web", "project"], schedule: { at: "07:00", tz: "UTC" } }, "owner", NOW);
    const file = jobsFile();
    await Bun.write(file, (await Bun.file(file).text()).replaceAll(JSON.stringify(job.project), JSON.stringify(centralDir())));
    const res = await jobsModule.read(db(), new URL(`http://x/api/jobs/${job.id}`));
    expect(((await res!.json()) as { job: object }).job).toMatchObject({ project: "", needs: ["web"] });
    expect((await editJob(job.id, {}, "owner", NOW)).project).toBe("");
  });
});
