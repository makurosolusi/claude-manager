import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SSH_HOSTS_MAX, sshHostNames } from "../src/nodes/ssh.hosts.ts";

let dir: string;
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), "cm-ssh-hosts-")); });
afterAll(async () => { await rm(dir, { recursive: true, force: true }); });

const namesOf = async (text: string) => {
  const path = join(dir, "config");
  await Bun.write(path, text);
  return sshHostNames(path);
};

describe("ssh host names", () => {
  test("plain Host names only: no wildcards, no other content, no Include", async () => {
    const names = await namesOf([
      "Include other.conf", "Host build-box bb # the CI one", "  HostName 10.0.0.5", "  User root", "  IdentityFile ~/.ssh/id_secret",
      "Host *", "Host web-? !old -oProxyCommand=x", "host=\"quoted\"", "# Host commented", "Match host secret", "Host build-box",
    ].join("\r\n"));
    expect(names).toEqual(["build-box", "bb", "quoted"]);
  });
  test("a missing or unreadable file means no names", async () => {
    expect(await sshHostNames(join(dir, "none"))).toEqual([]);
    expect(await sshHostNames(dir)).toEqual([]);
  });
  test("a file over 256 KB is not read", async () => {
    expect(await namesOf(`Host big\n${"#".repeat(256 * 1024)}`)).toEqual([]);
  });
  test("the list is capped", async () => {
    expect(await namesOf(Array.from({ length: SSH_HOSTS_MAX + 5 }, (_, i) => `Host h${i}`).join("\n"))).toHaveLength(SSH_HOSTS_MAX);
  });
});
