import { sha256Hex } from "../src/market/contract/contract.signature.ts";
import { AGENT, SCRIPT, SKILL_MD, type bundleMarket } from "./market.bundle.fixture.ts";

// Builds `.agent` files for tests (test-only): unsigned ones from text, signed ones from a fake market version.

const size = (s: string) => new TextEncoder().encode(s).byteLength;
export const T1 = "2026-12-03T10:00:00.000Z";
export const T2 = "2026-12-07T10:00:00.000Z";
export const V1_FILES = { "SKILL.md": SKILL_MD(), "scripts/shot.mjs": SCRIPT(1) };

export const fileEntry = (path: string, content: string, mode?: "0644" | "0755") =>
  ({ path, size: size(content), sha256: sha256Hex(content), mode: mode ?? (path.startsWith("scripts/") ? "0755" : "0644"), content });

/** A valid unsigned agent file as an object; `files` maps path -> content. */
export function agentFileObj(o: { name?: string; exportedAt?: string; agent?: string; files?: Record<string, string> } = {}): Record<string, unknown> {
  const agent = o.agent ?? AGENT();
  return {
    format: "claude-manager/agent", formatVersion: 1, minClientVersion: "3.16.0", exportedAt: o.exportedAt ?? T1, name: o.name ?? "shot",
    agent: { size: size(agent), sha256: sha256Hex(agent), content: agent },
    files: Object.entries(o.files ?? V1_FILES).sort(([a], [b]) => (a < b ? -1 : 1)).map(([p, c]) => fileEntry(p, c)),
  };
}

export const toText = (obj: unknown) => `${JSON.stringify(obj, null, 2)}\n`;
export const agentFileText = (o?: Parameters<typeof agentFileObj>[0]) => toText(agentFileObj(o));

/** The file a sender would export from `version` of the fake market (served bytes = manifest bytes). */
export function signedFileObj(fake: ReturnType<typeof bundleMarket>, version: string, url = "https://bundle.example.com"): Record<string, unknown> {
  const v = fake.versions.get(version)!;
  const files = (v.manifest.files ?? []).map((f) => ({ ...f, content: v.served.get(f.path)! }));
  return {
    format: "claude-manager/agent", formatVersion: 1, minClientVersion: "3.16.0", exportedAt: T2, name: "shot",
    agent: { size: size(v.agent), sha256: sha256Hex(v.agent), content: v.agent }, files, market: { url, manifest: v.manifest },
  };
}
