import { Database } from "bun:sqlite";
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { liveBinPath, liveInfo, probeVersion, promoteBinary } from "../src/install/live.binary.ts";
import { keptReady, keptValid, previousBinPath, previousInfoPath, readDataVersions, readPrevious } from "../src/install/previous.binary.ts";
import { useTempHome } from "./test.home.ts";
import { isWin, scriptBin } from "./test.platform.ts";

const ctx = useTempHome();
if (isWin) setDefaultTimeout(60_000); // each stand-in is compiled to an .exe there

/** A stand-in "binary" that reports `version`. */
function standIn(version: string): Promise<string> {
  const path = join(ctx.home, "build", version, "claude-manager");
  mkdirSync(dirname(path), { recursive: true });
  return scriptBin(path, `console.log(${JSON.stringify(version)});\n`);
}
const sha = (path: string) => new Bun.CryptoHasher("sha256").update(readFileSync(path)).digest("hex");

function database(path: string, version: number): void {
  mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.run("PRAGMA journal_mode = WAL");
  db.run("CREATE TABLE IF NOT EXISTS t (a)");
  db.run(`PRAGMA user_version = ${version}`);
  db.close();
}

test("an upgrade keeps the program that was live, with its version, sum and data numbers", async () => {
  await promoteBinary(await standIn("3.35.0"));
  expect(await readPrevious()).toBeUndefined(); // a first install has nothing earlier
  database(join(ctx.app, "data.db"), 9);
  database(join(ctx.app, "tasks", "tasks.db"), 2);
  writeFileSync(join(ctx.app, "tasks", "junk"), "");
  mkdirSync(join(ctx.app, "nodes"), { recursive: true });
  writeFileSync(join(ctx.app, "nodes", "nodes.db"), "this is not a database, it is long enough to have a header".repeat(4));
  await promoteBinary(await standIn("3.36.0"));
  const info = (await readPrevious())!;
  expect(info).toMatchObject({ version: "3.35.0", sha256: sha(previousBinPath()), data: { "data.db": 9, "tasks.db": 2 } });
  expect(info.data).not.toHaveProperty("nodes.db"); // unreadable: left out
  expect(await probeVersion(previousBinPath())).toBe("3.35.0");
  expect(await keptValid(info)).toBe(true);
});

test("the same version again, or a lower one, leaves the record alone", async () => {
  await promoteBinary(await standIn("3.35.0"));
  await promoteBinary(await standIn("3.36.0"));
  const record = readFileSync(previousInfoPath(), "utf8");
  await promoteBinary(await standIn("3.36.0"));
  expect(readFileSync(previousInfoPath(), "utf8")).toBe(record);
  await promoteBinary(await standIn("3.34.0"));
  expect(readFileSync(previousInfoPath(), "utf8")).toBe(record);
  expect(await probeVersion(previousBinPath())).toBe("3.35.0");
});

test("swapped in place: the copy comes from .prev, which stays", async () => {
  await promoteBinary(await standIn("3.35.0"));
  const prev = `${liveBinPath()}.prev`;
  writeFileSync(prev, readFileSync(liveBinPath()), { mode: 0o755 });
  writeFileSync(liveBinPath(), readFileSync(await standIn("3.36.0")));
  await promoteBinary(liveBinPath());
  expect(await readPrevious()).toMatchObject({ version: "3.35.0", sha256: sha(prev) });
  expect(existsSync(prev)).toBe(true);
});

test("swapped in place without .prev: the version alone is recorded", async () => {
  await promoteBinary(await standIn("3.35.0"));
  writeFileSync(liveBinPath(), readFileSync(await standIn("3.36.0")));
  await promoteBinary(liveBinPath());
  const info = (await readPrevious())!;
  expect(info).toMatchObject({ version: "3.35.0", sha256: null });
  expect(keptReady(info)).toBe(false);
});

test("a copy that cannot be written never fails the upgrade", async () => {
  await promoteBinary(await standIn("3.35.0"));
  writeFileSync(join(ctx.app, "bin", "previous"), "a file where the folder belongs");
  expect((await promoteBinary(await standIn("3.36.0"))).version).toBe("3.36.0");
  expect((await liveInfo())?.version).toBe("3.36.0");
  expect((await readPrevious())).toMatchObject({ version: "3.35.0", sha256: null });
});

test("a damaged copy is not valid; a damaged record reads as nothing", async () => {
  await promoteBinary(await standIn("3.35.0"));
  await promoteBinary(await standIn("3.36.0"));
  writeFileSync(previousBinPath(), "broken");
  expect(await keptValid((await readPrevious())!)).toBe(false);
  rmSync(previousBinPath());
  expect(keptReady((await readPrevious())!)).toBe(false);
  writeFileSync(previousInfoPath(), '{"version":"latest"}');
  expect(await readPrevious()).toBeUndefined();
});

test("no databases yet: no numbers", () => {
  expect(readDataVersions()).toEqual({});
});
