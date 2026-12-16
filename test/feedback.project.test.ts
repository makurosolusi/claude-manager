import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeOrigin, projectKey } from "../src/feedback/feedback.project.ts";

const base = () => mkdtempSync(join(tmpdir(), "cm-fb-key-"));
const repo = (dir: string, origin?: string) => {
  mkdirSync(join(dir, ".git"), { recursive: true });
  writeFileSync(join(dir, ".git", "config"), origin ? `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${origin}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n` : "[core]\n\tbare = false\n");
};
const KEY = /^[A-Za-z0-9._~-]{1,80}$/;

test("the key is the folder name plus 6 hex of the origin hash, in the server's alphabet", () => {
  const dir = join(base(), "My App");
  repo(dir, "https://github.com/org/my-app.git");
  expect(projectKey(dir)).toMatch(/^My-App-[0-9a-f]{6}$/);
  expect(projectKey(dir)).toMatch(KEY);
});

test("the same origin in another form or folder gives the same hash; another origin differs", () => {
  const a = join(base(), "app");
  const b = join(base(), "app");
  const c = join(base(), "app");
  repo(a, "https://github.com/org/app.git");
  repo(b, "git@github.com:org/app");
  repo(c, "https://github.com/other/app.git");
  expect(projectKey(a)).toBe(projectKey(b));
  expect(projectKey(a)).not.toBe(projectKey(c));
  expect(normalizeOrigin("ssh://git@Host.com:22/org/app.git/")).toBe("host.com:22/org/app");
  expect(normalizeOrigin("git@github.com:org/app.git")).toBe("github.com/org/app");
});

test("a subfolder of the project has the project's key", () => {
  const dir = join(base(), "app");
  repo(dir, "https://github.com/org/app.git");
  mkdirSync(join(dir, "src", "deep"), { recursive: true });
  expect(projectKey(join(dir, "src", "deep"))).toBe(projectKey(dir));
});

test("a linked worktree maps to the key of the main checkout", () => {
  const root = base();
  const main = join(root, "app");
  repo(main, "https://github.com/org/app.git");
  const wt = join(root, "wt-feature");
  const gitdir = join(main, ".git", "worktrees", "wt-feature");
  mkdirSync(gitdir, { recursive: true });
  writeFileSync(join(gitdir, "commondir"), "../..\n");
  mkdirSync(wt, { recursive: true });
  writeFileSync(join(wt, ".git"), `gitdir: ${gitdir}\n`);
  expect(projectKey(wt)).toBe(projectKey(main));
  expect(projectKey(wt)).toMatch(/^app-[0-9a-f]{6}$/);
});

test("with no origin the hash is of the absolute path: two folders of one name differ, one folder is stable", () => {
  const a = join(base(), "tool");
  const b = join(base(), "tool");
  repo(a);
  repo(b);
  expect(projectKey(a)).toMatch(/^tool-[0-9a-f]{6}$/);
  expect(projectKey(a)).toBe(projectKey(a));
  expect(projectKey(a)).not.toBe(projectKey(b));
});

test("a folder that is not a repo still gets a valid key, and an odd name is cut to the alphabet and the length", () => {
  const plain = join(base(), "notes");
  mkdirSync(plain, { recursive: true });
  expect(projectKey(plain)).toMatch(/^notes-[0-9a-f]{6}$/);
  const odd = join(base(), `ünï cøde ${"x".repeat(120)}`);
  mkdirSync(odd, { recursive: true });
  expect(projectKey(odd)).toMatch(KEY);
});
