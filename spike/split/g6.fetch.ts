// SPIKE: do not merge
// G6 + G1 prerequisite: download the pinned official Bun zip for this OS, verify it against the release's SHASUMS256.txt,
// extract it, and compare the extracted binary's sha256 with a host bun (process.execPath by default).
// usage: bun spike/split/g6.fetch.ts <outdir> [host-bun]     (prints the extracted bun path as the last line)
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PINNED } from "./split.lib.ts";

const [out, host = process.execPath] = Bun.argv.slice(2);
if (!out) throw new Error("usage: g6.fetch.ts <outdir> [host-bun]");
const os = { darwin: "darwin", linux: "linux", win32: "windows" }[process.platform as string];
const cpu = { arm64: "aarch64", x64: "x64" }[process.arch as string];
if (!os || !cpu) throw new Error(`unsupported platform ${process.platform}/${process.arch}`);
const asset = `bun-${os}-${cpu}.zip`;
const base = `https://github.com/oven-sh/bun/releases/download/bun-v${PINNED}`;
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

mkdirSync(out, { recursive: true });
const sums = await (await fetch(`${base}/SHASUMS256.txt`)).text();
const want = sums.split("\n").map((l) => l.trim().split(/\s+/)).find(([, n]) => n === asset)?.[0];
if (!want) throw new Error(`${asset} not in SHASUMS256.txt of bun-v${PINNED}`);
const res = await fetch(`${base}/${asset}`);
if (!res.ok) throw new Error(`download ${asset}: HTTP ${res.status}`);
const zip = new Uint8Array(await res.arrayBuffer());
const got = sha(zip);
console.log(`zip ${asset}: ${(zip.length / 1e6).toFixed(1)} MB, sha256 ${got} ${got === want ? "== SHASUMS256.txt" : `!= SHASUMS256.txt (${want})`}`);
if (got !== want) throw new Error("zip hash mismatch");
const zipPath = join(out, asset);
writeFileSync(zipPath, zip);
// bsdtar (macOS, Windows 10+) reads zips; Linux runners have unzip.
const x = process.platform === "linux" ? Bun.spawnSync(["unzip", "-q", "-o", zipPath, "-d", out]) : Bun.spawnSync(["tar", "-xf", zipPath, "-C", out]);
if (x.exitCode !== 0) throw new Error(`extract ${asset}: ${x.stderr.toString()}`);
const exe = join(out, asset.replace(/\.zip$/, ""), process.platform === "win32" ? "bun.exe" : "bun");
const extracted = sha(readFileSync(exe));
const hostSha = sha(readFileSync(host));
console.log(`extracted bun sha256 ${extracted}`);
console.log(`host bun (${host}) sha256 ${hostSha} -> ${hostSha === extracted ? "BYTE-IDENTICAL to the official binary" : "DIFFERENT from the official binary"}`);
console.log(exe);
