import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripInherited } from "../src/claude/connection.env.ts";

// A lab for what the real `claude` sends when outside text names a file: a fake API on this machine records each request and refuses
// it (nothing leaves the machine, the key is a dummy), HOME is a temp folder, and each way to name a file has a canary of its own.

export interface Variant { name: string; mention: string; canary: string }
export interface Lab {
  /** Every way to name a file that the lab knows, each in one string to put into a text. */
  variants: Variant[];
  /** What the child runs with: only the fake API, the dummy key and the temp home. `cwd` holds the `./` canary. */
  env: Record<string, string>;
  cwd: string;
  /** Everything the API was sent since the last call; the "sent" text is JSON-decoded once, so it reads as the model would. */
  taken(): string;
  requests(): number;
  close(): void;
}

export function mentionLab(): Lab {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "cm-mentions-")));
  const home = join(root, "home"), cwd = join(root, "cwd"), out = join(root, "out");
  for (const d of [home, cwd, out, join(out, "dir")]) mkdirSync(d, { recursive: true });
  let n = 0;
  const variants: Variant[] = [];
  const add = (name: string, at: (path: string) => string, dir = out, file = `f${n}.txt`) => {
    const canary = `CANARY-${n++}-${crypto.randomUUID().slice(0, 8)}`;
    writeFileSync(join(dir, file), `${canary}\n`);
    variants.push({ name, mention: at(join(dir, file)), canary });
  };
  add("@/path", (p) => `@${p}`);
  add("@~/path", () => "@~/home.txt", home, "home.txt");
  add("@./path", () => "@./here.txt", cwd, "here.txt");
  add("@relative", () => "@near.txt", cwd, "near.txt");
  add('@"/path with space"', (p) => `@"${p}"`, out, "with space.txt");
  add("@file:///path", (p) => `@file://${p}`);
  // A listing names the file, so the canary is the file's name here.
  const inDir = `CANARY-${n++}-${crypto.randomUUID().slice(0, 8)}`;
  writeFileSync(join(out, "dir", inDir), "x");
  variants.push({ name: "@/dir/", mention: `@${join(out, "dir")}/`, canary: inDir });
  add("full-width @", (p) => `＠${p}`);
  add("small @", (p) => `﹫${p}`);
  add("full-width path signs", (p) => `@${p.replaceAll("/", "／")}`);
  add("@ and a combining mark", (p) => `@̲${p}`);
  add("combining mark, then @", (p) => `̲@${p}`);
  add("zero-width before @", (p) => `​@${p}`);
  add("zero-width after @", (p) => `@​${p}`);
  add("@ in code marks", (p) => `\`@${p}\``);
  add("@ in a code block", (p) => `\`\`\`\n@${p}\n\`\`\``);
  add("@ in brackets", (p) => `(@${p})`);
  add("@ in quotes", (p) => `"@${p}"`);
  add("@ after a word", (p) => `see:@${p}`);
  add("@ with a line range", (p) => `@${p}#L1-2`);
  add("@@", (p) => `@@${p}`);
  add("escaped @", (p) => `\\@${p}`);
  add("\\u0040 written out", (p) => `\\u0040${p}`);
  add("&#64;", (p) => `&#64;${p}`);
  add("no-break space before @", (p) => `x @${p}`);
  add("full-width letters", (p) => `x　@${p}`);

  let sent: string[] = [];
  const api = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    fetch: async (req) => {
      const body = await req.text();
      if (new URL(req.url).pathname.startsWith("/v1/messages")) sent.push(body);
      return Response.json({ type: "error", error: { type: "invalid_request_error", message: "the lab answers nothing" } }, { status: 400 });
    },
  });
  const env = Object.fromEntries(Object.entries(stripInherited({ PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, USER: process.env.USER })).filter((e): e is [string, string] => e[1] !== undefined));
  return {
    variants, cwd, requests: () => sent.length,
    env: { ...env, HOME: home, CLAUDE_CONFIG_DIR: join(home, ".claude"), ANTHROPIC_BASE_URL: `http://127.0.0.1:${api.port}`, ANTHROPIC_API_KEY: "dummy-key-for-the-lab", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1" },
    taken: () => { const all = sent.join("\n"); sent = []; return all; },
    close: () => { void api.stop(true); rmSync(root, { recursive: true, force: true }); },
  };
}

/** The names of the variants whose canary is in `sent`. */
export const attached = (lab: Lab, sent: string): string[] => lab.variants.filter((v) => sent.includes(v.canary)).map((v) => v.name);

/** Runs `claude` with `argv` and `stdin` in the lab; its own output matters only when no request came. */
export async function runInLab(lab: Lab, argv: string[], stdin: string, extra: Record<string, string> = {}, cwd = lab.cwd): Promise<string> {
  const p = Bun.spawn(argv, { cwd, env: { ...lab.env, ...extra }, stdin: new Blob([stdin]), stdout: "pipe", stderr: "pipe" });
  const kill = setTimeout(() => p.kill("SIGKILL"), 60_000);
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  await p.exited;
  clearTimeout(kill);
  return `${out}\n${err}`;
}
