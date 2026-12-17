import { describe, expect, test } from "bun:test";
import { groupApps, type AppGroup } from "../src/machine/apps.group.ts";
import type { LsApp } from "../src/machine/apps.parse.ts";
import { protectedReason } from "../src/machine/apps.protect.ts";
import type { PsRow } from "../src/machine/process.scan.ts";

// test-only: fake apps and ps rows; nothing is read from this computer.
const ctx = { frontAsn: null, selfPids: [1] };
const ls = (name: string, bundleId: string, pid = 100, over: Partial<LsApp> = {}): LsApp =>
  ({ asn: `0x0-0x${pid}`, name, bundleId, bundlePath: `/Applications/${name}.app`, execPath: `/Applications/${name}.app/Contents/MacOS/${name}`, pid, type: "Foreground", ...over });
const ps = (pid: number, command: string, over: Partial<PsRow> = {}): PsRow => ({ pid, ppid: 1, uid: 501, ageSec: 3600, rssKb: 100, cpu: 0, stat: "S", tty: "??", command, ...over });
const group = (app: LsApp, extra: PsRow[] = []): AppGroup => groupApps([app], [ps(app.pid, app.execPath), ...extra], new Map())[0]!;

describe("protectedReason", () => {
  test("an ordinary idle app is not protected", () => {
    expect(protectedReason(group(ls("Xcode", "com.apple.dt.Xcode")), ctx)).toBeNull();
  });

  test("Chrome is protected when a Chrome Remote Desktop process runs under it, by command alone", () => {
    const chrome = ls("Google Chrome", "com.google.Chrome");
    expect(protectedReason(group(chrome), ctx)).toBeNull();
    for (const child of ["/Applications/Google Chrome.app/Contents/Frameworks/x/remoting_host --foo", "/Applications/Google Chrome.app/Contents/Support/chrome-remote-desktop-host", "/Applications/Google Chrome.app/Contents/Helper/remote-assistance-host"]) {
      expect(protectedReason(group(chrome, [ps(101, child)]), ctx)).toMatch(/remote access/);
    }
  });

  test("an app whose own process is missing from the group fails closed", () => {
    const app = ls("Foo", "com.example.foo");
    const g = { ...group(app), rows: [ps(999, "/Applications/Foo.app/Contents/Helper")] };
    expect(protectedReason(g, ctx)).toBe("its processes could not be read");
    expect(protectedReason({ ...g, rows: [] }, ctx)).toBe("its processes could not be read");
  });

  test("remote access, tunnel and VPN apps are protected", () => {
    const apps: [string, string][] = [
      ["Jump Desktop", "com.p5sys.jump.mac.viewer"], ["NoMachine", "com.nomachine.nxplayer"], ["Screens 5", "com.edovia.screens5.mac"], ["TigerVNC", "org.tigervnc.vncviewer"],
      ["TightVNC Viewer", "com.tightvnc.viewer"], ["VNC Viewer", "com.realvnc.vncviewer"], ["Windows App", "com.microsoft.rdc.macos"], ["Microsoft Remote Desktop", "com.microsoft.rdc.mac"],
      ["RustDesk", "com.carriez.rustdesk"], ["Parsec", "tv.parsec.www"], ["Splashtop Business", "com.splashtop.business"], ["LogMeIn Client", "com.logmein.client"],
      ["Tailscale", "io.tailscale.ipn.macos"], ["ZeroTier One", "com.zerotier.one"], ["WireGuard", "com.wireguard.macos"], ["NordVPN", "com.nordvpn.macos"], ["TeamViewer", "com.teamviewer.TeamViewer"], ["AnyDesk", "com.philandro.anydesk"],
    ];
    for (const [name, id] of apps) expect([name, protectedReason(group(ls(name, id)), ctx)]).toEqual([name, expect.stringMatching(/remote access|VPN/)]);
  });

  test("the desktop and the terminal apps are protected", () => {
    const apps: [string, string, Partial<LsApp>][] = [
      ["Finder", "com.apple.finder", { bundlePath: "/Users/x/Finder.app" }], ["Dock", "com.apple.dock", { bundlePath: "/Users/x/Dock.app" }], ["loginwindow", "com.apple.loginwindow", { bundlePath: "/Users/x/lw.app" }],
      ["WindowServer", "com.apple.WindowServer", { bundlePath: "/Users/x/ws.app" }], ["SystemUIServer", "com.apple.systemuiserver", { bundlePath: "/Users/x/ui.app" }],
      ["Terminal", "com.apple.Terminal", {}], ["iTerm2", "com.googlecode.iterm2", {}], ["Ghostty", "com.mitchellh.ghostty", {}], ["Warp", "dev.warp.Warp-Stable", {}],
      ["kitty", "net.kovidgoyal.kitty", {}], ["WezTerm", "com.github.wez.wezterm", {}], ["Alacritty", "org.alacritty", {}],
    ];
    for (const [name, id, over] of apps) expect([name, protectedReason(group(ls(name, id, 100, over)), ctx)]).toEqual([name, expect.stringMatching(/desktop or a terminal/)]);
  });
});
