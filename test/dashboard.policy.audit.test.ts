import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdirSync } from "node:fs";
import { run } from "../src/cli.ts";
import { openDb } from "../src/db/db.schema.ts";
import { ingestPolicyAudit, policyAuditPath } from "../src/ingest/policy.audit.ingest.ts";
import { handleRequest } from "../src/server/dashboard.api.ts";
import type { AuditResponse, PolicyResponse } from "../src/server/policy.types.ts";
import type { WriteSession } from "../src/server/write.guard.ts";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const PORT = 5757;
const BASE = `http://127.0.0.1:${PORT}`;
const RW: WriteSession = { readOnly: false, token: "t".repeat(64) }; // test-only token
const RO: WriteSession = { readOnly: true, token: null };
let db: Database;
let cwd: string;

const get = async <T = PolicyResponse>(path = "/api/policy", session = RW) => {
  const res = (await handleRequest(new Request(BASE + path), db, PORT, undefined, session)) as Response;
  return { res, body: (await res.json()) as T };
};

beforeEach(async () => {
  cwd = process.cwd();
  db = openDb();
  const log = console.log;
  console.log = () => {};
  try {
    await run(["install"]);
  } finally {
    console.log = log;
  }
});
afterEach(() => {
  process.chdir(cwd);
  db.close();
});

describe("GET /api/policy/audit", () => {
  const line = (i: number, role: string, decision: string, tool = "Bash") =>
    JSON.stringify({ ts: new Date(Date.now() - i * 60_000).toISOString(), session_id: `s${i}`, agent_id: "a1", role, tool, cap: "shell", decision, rule: `role:${role}.shell`, mode: "default" });

  // The API no longer ingests on demand (the dashboard sync loop does), so ingest here as a sync tick would.
  beforeEach(async () => {
    mkdirSync(ctx.app, { recursive: true });
    const lines = [...Array.from({ length: 5 }, (_, i) => line(i, "coder", "allow")), line(5, "coder", "deny", "Edit"), line(6, "reviewer", "ask")];
    appendFileSync(policyAuditPath(), `${lines.join("\n")}\n`);
    await ingestPolicyAudit(db);
  });

  test("does not ingest on read: lines appended after the last sync wait for the next tick", async () => {
    appendFileSync(policyAuditPath(), `${line(9, "coder", "allow")}\n`);
    expect((await get<AuditResponse>("/api/policy/audit")).body.total).toBe(7);
    await ingestPolicyAudit(db);
    expect((await get<AuditResponse>("/api/policy/audit")).body.total).toBe(8);
  });

  test("paginates newest first, facets count every row, never returns agent_id", async () => {
    const { res, body } = await get<AuditResponse>("/api/policy/audit?size=3&page=2", RO);
    expect(res.status).toBe(200);
    expect(body.total).toBe(7);
    expect(body.page).toBe(2);
    expect(body.size).toBe(3);
    expect(body.items.map((r) => r.session_id)).toEqual(["s3", "s4", "s5"]);
    expect(body.items[0]).not.toHaveProperty("agent_id");
    expect(body.items.every((r) => /^[0-9a-f]+$/.test(r.id))).toBe(true);
    expect(new Set(body.items.map((r) => r.id)).size).toBe(3);
    expect(body.facets.role).toEqual([{ value: "coder", count: 6 }, { value: "reviewer", count: 1 }]);
    expect(body.facets.decision).toContainEqual({ value: "deny", count: 1 });
  });

  test("filters by role, decision, tool and q; default size 50", async () => {
    const coderDeny = (await get<AuditResponse>("/api/policy/audit?role=coder&decision=deny")).body;
    expect(coderDeny.total).toBe(1);
    expect(coderDeny.size).toBe(50);
    expect((await get<AuditResponse>("/api/policy/audit?tool=Bash")).body.total).toBe(6);
    expect((await get<AuditResponse>("/api/policy/audit?q=reviewer")).body.total).toBe(1);
    const cap = (await get<AuditResponse>("/api/policy/audit?cap=shell&cap=edit")).body;
    expect(cap.total).toBe(7);
    expect((await get<AuditResponse>("/api/policy/audit?cap=edit")).body.total).toBe(0);
    expect(cap.facets.capability).toEqual([{ value: "shell", count: 7 }]);  });

  test("items carry their detail parsed (null when not recorded) and the logDetail in effect; project filters", async () => {
    const project = `${ctx.home}/work/app`;
    const d = { project, target: "dist/qa", command: "rm -rf /opt/build/cache dist/qa", tool: "Bash" };
    appendFileSync(policyAuditPath(), `${JSON.stringify({ ...JSON.parse(line(0, "releaser", "notice")), rule: "notice:delete", cap: "delete", detail: d })}\n`);
    await ingestPolicyAudit(db);
    const { body } = await get<AuditResponse>("/api/policy/audit");
    expect(body.logDetail).toBe("full");
    expect(body.items.find((r) => r.role === "releaser")!.detail).toEqual(d);
    expect(body.items.find((r) => r.role === "coder")!.detail).toBeNull();
    expect((await get<AuditResponse>(`/api/policy/audit?project=${encodeURIComponent(project)}`)).body.total).toBe(1);
    expect((await get<AuditResponse>("/api/policy/audit?q=opt%2Fbuild")).body.total).toBe(1);
    expect(body.facets.project).toEqual([{ value: project, count: 1 }]);
    setPrivacy(true);
    try {
      const masked = (await get<AuditResponse>("/api/policy/audit")).body;
      expect(masked.items.find((r) => r.role === "releaser")!.detail).toEqual({ ...d, project: "~/work/app", command: "rm -rf [path] dist/qa" });
      expect(masked.facets.project).toEqual([{ value: "~/work/app", count: 1 }]);
      expect(JSON.stringify(masked)).not.toContain(ctx.home);
      expect((await get<AuditResponse>("/api/policy/audit?project=~/work/app")).body.total).toBe(1);
      // The stored detail is unmasked: privacy mode must not match on it (the HOME part, or the hidden /opt path).
      for (const q of ["opt/build", "work/app", "dist/qa"]) expect((await get<AuditResponse>(`/api/policy/audit?q=${encodeURIComponent(q)}`)).body.total).toBe(0);
    } finally {
      setPrivacy(false);
    }
  });

  test("400 on size > 100, page 0 and a bad since", async () => {
    for (const q of ["size=101", "page=0", "since=yesterday"]) {
      expect((await get(`/api/policy/audit?${q}`)).res.status).toBe(400);
    }
  });
});
