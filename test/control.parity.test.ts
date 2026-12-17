import { expect, test } from "bun:test";
import { join } from "node:path";
import { commands } from "../src/commands/commands.registry.ts";
import { OPS, ELSEWHERE, EXEMPT } from "../src/control/ops.catalog.ts";
import { GROUP_COMMANDS, synopsis } from "../src/control/control.usage.ts";
import { groupOf } from "../src/control/control.types.ts";
import { API_MODULES, isWriteRoute } from "../src/server/api.routes.ts";

// Every API write route must have an operation, another command that does it, or an exemption with its reason. Routes are
// predicates, not a list, so candidate paths are read out of the server's source (path constants, templates and regexes),
// then asked of the real predicates: a new route written the usual way is found, and fails here until it is listed.

const SERVER = join(import.meta.dir, "..", "src", "server");
const WRITE_METHODS = ["POST", "PUT", "PATCH", "DELETE", "HEAD"]; // HEAD: the file route answers it through the write hook (the dashboard lets GET through alone)
/** One value per id shape a route may require. */
const IDS = ["4b0cf840-1111-4222-8333-444455556666", "0123456789ab", "g1", "coder"];

/** The paths a route regex source accepts: optional groups both ways, alternatives each, and an id or word for a capture. */
function expand(source: string, words: string[]): string[] {
  let outs = [""];
  const text = source.replace(/^\^/, "").replace(/\$$/, "").replaceAll("\\/", "/");
  for (let i = 0; i < text.length; ) {
    if (text[i] !== "(") { outs = outs.map((o) => o + text[i]); i++; continue; }
    let depth = 0, j = i;
    for (; j < text.length; j++) {
      if (text[j] === "[") { while (text[j] !== "]") j++; continue; }
      if (text[j] === "(") depth++;
      else if (text[j] === ")" && --depth === 0) break;
    }
    const optional = text[j + 1] === "?";
    const inner = text.slice(i + 1, j).replace(/^\?:/, "");
    const alternatives = /^[a-z|-]+$/.test(inner) ? inner.split("|") : inner.startsWith("/") ? expand(inner, words) : /^\[a-z-?\]\+$/.test(inner) ? words : IDS;
    outs = outs.flatMap((o) => [...(optional ? [o] : []), ...alternatives.map((a) => o + a)]);
    i = j + (optional ? 2 : 1);
  }
  return outs;
}

/** Candidate paths of one source file. */
export function candidates(src: string): string[] {
  const words = [...new Set([...src.matchAll(/"([a-z][a-z-]+)"/g)].map((m) => m[1]!))];
  const consts: Record<string, string> = {};
  const found = new Set<string>();
  const fill = (t: string): string | null => {
    let missing = false;
    const out = t.replace(/\$\{([\w.]+)\}/g, (_, k: string) => consts[k] ?? ((missing = true), ""));
    return missing ? null : out;
  };
  for (let pass = 0; pass < 4; pass++) {
    for (const m of src.matchAll(/(?:const |[{,] *)([A-Za-z_]+)(?: =|:) (?:"([^"]+)"|`([^`]+)`)/g)) {
      const v = m[2] ?? fill(m[3]!);
      if (v !== null) consts[m[1]!] = v;
    }
  }
  for (const m of src.matchAll(/"(\/api\/[^"]*)"|`([^`]*)`/g)) {
    const v = m[1] ?? fill(m[2]!);
    if (v?.startsWith("/api/")) found.add(v);
  }
  for (const v of Object.values(consts)) if (v.startsWith("/api/")) for (const w of ["", ...words.map((x) => `/${x}`)]) found.add(v + w);
  for (const m of src.matchAll(/\/(\^\\\/api\\\/(?:\\.|\[[^\]]*\]|[^/\n])+)\//g)) for (const p of expand(m[1]!, words)) found.add(p);
  for (const m of src.matchAll(/new RegExp\(`([^`]+)`\)/g)) {
    const v = fill(m[1]!);
    if (v) for (const p of expand(v, words)) found.add(p);
  }
  return [...found];
}

async function writeRoutes(): Promise<string[]> {
  const routes = new Set<string>();
  for await (const file of new Bun.Glob("*.ts").scan(SERVER)) {
    for (const p of candidates(await Bun.file(join(SERVER, file)).text())) for (const m of WRITE_METHODS) if (!p.endsWith("/") && isWriteRoute(m, p)) routes.add(`${m} ${p}`);
  }
  return [...routes];
}

const LISTED = [...OPS.map((o) => ({ method: o.method as string, path: o.path })), ...ELSEWHERE, ...EXEMPT];
const matcher = (path: string) => new RegExp(`^${path.replace(/:\w+/g, "[^/]+")}$`);
const covers = (route: string, e: { method: string; path: string }) => {
  const [method, path] = route.split(" ") as [string, string];
  return e.method === method && matcher(e.path).test(path);
};

test("a module the scan can't see would be caught: every module that can write has a found route", async () => {
  const routes = await writeRoutes();
  const silent = API_MODULES.filter((m) => !routes.some((r) => m.isWrite(...(r.split(" ") as [string, string]))));
  // decisions, self-work (and any other read-only module) have no write route at all.
  for (const m of silent) expect(String(m.isWrite)).toMatch(/=> (?:false|!1)/);
  expect(routes.length).toBeGreaterThan(50);
});

test("every API write route has an operation, a command or an exemption with a reason", async () => {
  const missing = (await writeRoutes()).filter((r) => !LISTED.some((e) => covers(r, e)));
  expect(missing).toEqual([]);
  for (const e of EXEMPT) expect(e.reason.length).toBeGreaterThan(20);
});

test("the scan itself finds every write route that is listed (a blind scan would pass the test above)", async () => {
  const routes = await writeRoutes();
  // Protection routes may go away on another branch; only operations must be real.
  const unseen = OPS.filter((o) => o.method !== "GET" && !routes.some((r) => covers(r, o))).map((o) => `${o.method} ${o.path}`);
  expect(unseen).toEqual([]);
});

test("a new write route without an entry is reported", () => {
  const src = 'const BASE = "/api/newthing";\nconst ITEM = /^\\/api\\/newthing\\/([^/]+)\\/([a-z]+)$/;\nconst A = ["freeze"];\n';
  expect(candidates(src)).toContain("/api/newthing");
  expect(candidates(src)).toContain("/api/newthing/coder/freeze");
  expect(LISTED.some((e) => covers("POST /api/newthing", e))).toBe(false);
});

test("every command named elsewhere exists, with that subcommand in its usage", () => {
  for (const { cli } of ELSEWHERE) {
    const [cmd, sub] = cli.split(" ");
    expect([cli, new RegExp(`\\b${sub}\\b`).test(commands.find((c) => c.name === cmd)?.usage ?? "")]).toEqual([cli, true]);
  }
});

test("every operation is in the usage text of its command, word for word", () => {
  for (const op of OPS) {
    const owner = (GROUP_COMMANDS as readonly string[]).includes(groupOf(op)) ? groupOf(op) : "app";
    expect(commands.find((c) => c.name === owner)!.usage).toContain(synopsis(op));
  }
  expect(new Set(OPS.map((o) => o.id)).size).toBe(OPS.length);
});

test("every destructive operation shows something before it runs", () => {
  for (const o of OPS.filter((x) => x.destructive)) expect([o.id, !!(o.before ?? o.run)]).toEqual([o.id, true]);
  for (const o of OPS.filter((x) => x.method === "DELETE")) expect([o.id, o.destructive]).toEqual([o.id, true]);
});

/** GET paths in the source that no operation reads; each with why. */
const READS_ELSEWHERE: Record<string, string> = {
  "/api/session": "the page's own write token", "/api/managers/ws": "the live socket", "/api/policy/sleep": "claude-manager sleep status (in policy.show)",
  "/api/projects/insights": "dashboard only: sparklines and agents for the Projects cards; `claude-manager projects` lists the same projects",
};
test("every read route has an operation", async () => {
  const reads = new Set<string>();
  for await (const file of new Bun.Glob("*.ts").scan(SERVER)) {
    const src = await Bun.file(join(SERVER, file)).text();
    for (const m of src.matchAll(/path === "(\/api\/[^"]+)"/g)) reads.add(m[1]!);
    for (const m of src.matchAll(/`\$\{(?:BASE|PREFIX|CLAUDE_API|CLAUDE_PATH)\}\/([a-z-]+)`/g)) for (const g of ["/api/claude", "/api/machine", "/api/managers"]) if (OPS.some((o) => o.method === "GET" && o.path === `${g}/${m[1]}`)) reads.add(`${g}/${m[1]}`);
  }
  for (const p of ["system", "processes", "usage", "trash"]) reads.add(`/api/machine/${p}`);
  const missing = [...reads].filter((p) => !READS_ELSEWHERE[p] && !LISTED.some((e) => matcher(e.path).test(p)));
  expect(missing).toEqual([]);
});
