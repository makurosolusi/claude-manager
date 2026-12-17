import { describe, expect, test } from "bun:test";
import { browse } from "../src/commands/open.command.ts";
import { isPublicAddress, sshServerIp, tunnelHint } from "../src/server/dashboard.reach.ts";

// test-only addresses (RFC 5737 documentation ranges)
const SSH = { SSH_CONNECTION: "198.51.100.7 50000 203.0.113.9 22", USER: "deploy" };

describe("tunnelHint", () => {
  test("takes the server ip from the third SSH_CONNECTION field", () => {
    expect(sshServerIp(SSH)).toBe("203.0.113.9");
    const text = tunnelHint(5757, SSH).join("\n");
    expect(text).toContain("ssh -N -L 5757:127.0.0.1:5757 deploy@203.0.113.9");
    expect(text).toContain("claude-manager remotes add vps --ssh deploy@203.0.113.9");
  });

  test("outside ssh it uses placeholders; a malformed value gives no ip", () => {
    expect(sshServerIp({})).toBeUndefined();
    expect(sshServerIp({ SSH_CONNECTION: "garbage" })).toBeUndefined();
    expect(tunnelHint(5800, {}).join("\n")).toContain("ssh -N -L 5800:127.0.0.1:5800 user@<server ip>");
  });
});

describe("browse", () => {
  test("on headless Linux nothing is spawned and the hint is printed", () => {
    const spawned: string[][] = [];
    const lines: string[] = [];
    const opened = browse("http://127.0.0.1:5757/#/", { platform: "linux", env: SSH, spawn: (a) => void spawned.push(a), out: (l) => void lines.push(l) });
    expect(opened).toBe(false);
    expect(spawned).toEqual([]);
    expect(lines.join("\n")).toContain("ssh -N -L 5757:127.0.0.1:5757 deploy@203.0.113.9");
  });

  test("with a display it spawns xdg-open; macOS spawns open", () => {
    const spawned: string[][] = [];
    const spawn = (a: string[]) => void spawned.push(a);
    expect(browse("http://127.0.0.1:5757/", { platform: "linux", env: { DISPLAY: ":0" }, spawn })).toBe(true);
    expect(browse("http://127.0.0.1:5757/", { platform: "darwin", env: {}, spawn })).toBe(true);
    expect(spawned).toEqual([["xdg-open", "http://127.0.0.1:5757/"], ["open", "http://127.0.0.1:5757/"]]);
  });
});

describe("isPublicAddress", () => {
  test("private, loopback, link-local, CGNAT and ULA are not public", () => {
    for (const a of ["10.1.2.3", "172.16.0.1", "172.31.255.1", "192.168.1.20", "127.0.0.1", "169.254.1.1", "100.64.0.1", "100.127.1.1", "::1", "fe80::1", "fd00::5", "fc00::1", "::ffff:192.168.1.5", "[fd00::5]", "localhost"]) {
      expect([a, isPublicAddress(a)]).toEqual([a, false]);
    }
  });

  test("other addresses are public", () => {
    for (const a of ["203.0.113.9", "8.8.8.8", "172.32.0.1", "100.128.0.1", "2001:db8::1", "::ffff:203.0.113.9"]) {
      expect([a, isPublicAddress(a)]).toEqual([a, true]);
    }
  });
});
