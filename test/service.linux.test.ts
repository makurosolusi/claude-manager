import { describe, expect, test } from "bun:test";
import { inContainer, isHeadless, systemdBooted } from "../src/machine/machine.headless.ts";
import { AUTO_LINGER_HEADLESS, BUS_HINT, tryEnableLinger } from "../src/service/service.linux.ts";
import { serviceOp, serviceStatus } from "../src/service/service.manager.ts";
import { darwinPlatform, linuxPlatform } from "../src/service/service.platform.ts";
import { fakeDeps, seedLiveBinary, SYSTEMCTL_RUNNING } from "./service.fake.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const PORT = 5757;

describe("headless detection", () => {
  test("linux with no display is headless; a display or another OS is not", () => {
    expect(isHeadless("linux", {})).toBe(true);
    expect(isHeadless("linux", { DISPLAY: ":0" })).toBe(false);
    expect(isHeadless("linux", { WAYLAND_DISPLAY: "wayland-0" })).toBe(false);
    expect(isHeadless("darwin", {})).toBe(false);
    expect(isHeadless("win32", {})).toBe(false);
  });

  test("systemd and container checks use the injected file check", () => {
    expect(systemdBooted((p) => p === "/run/systemd/system")).toBe(true);
    expect(systemdBooted(() => false)).toBe(false);
    expect(inContainer({}, (p) => p === "/.dockerenv")).toBe(true);
    expect(inContainer({}, (p) => p === "/run/.containerenv")).toBe(true);
    expect(inContainer({ container: "podman" }, () => false)).toBe(true);
    expect(inContainer({}, () => false)).toBe(false);
  });
});

describe("linux service without systemd", () => {
  test("install explains itself and runs nothing", async () => {
    seedLiveBinary();
    const { deps, fake } = fakeDeps({ platform: "linux", systemd: false, headless: true });
    await expect(serviceOp("install", PORT, deps)).rejects.toThrow(/needs systemd.*claude-manager dashboard.*tmux/s);
    expect(fake.calls).toEqual([]);
  });

  test("status reports not supported with the same fix", async () => {
    const { deps } = fakeDeps({ platform: "linux", systemd: false });
    const s = await serviceStatus(deps);
    expect(s.supported).toBe(false);
    expect(s.message).toContain("needs systemd");
  });
});

describe("linger on headless installs", () => {
  test("the linger argv carries the user name", async () => {
    seedLiveBinary();
    const { deps, fake } = fakeDeps({ platform: "linux", headless: true, status: { code: 0, stdout: SYSTEMCTL_RUNNING, stderr: "" } });
    await serviceOp("install", PORT, deps);
    expect(fake.calls).toContain("loginctl enable-linger tester");
    expect(fake.calls.indexOf("loginctl enable-linger tester")).toBeLessThan(fake.calls.indexOf("systemctl --user restart claude-manager.service"));
  });

  test("when it did not stick, the status says polkitd or sudo", async () => {
    seedLiveBinary();
    const { deps } = fakeDeps({ platform: "linux", headless: true, status: { code: 0, stdout: SYSTEMCTL_RUNNING, stderr: "" } });
    const s = await serviceOp("install", PORT, deps);
    expect(s.message).toContain("polkitd");
    expect(s.message).toContain("sudo loginctl enable-linger tester");
  });

  test("a loginctl that cannot start does not fail the install", async () => {
    seedLiveBinary();
    const { deps } = fakeDeps({ platform: "linux", headless: true, status: { code: 0, stdout: SYSTEMCTL_RUNNING, stderr: "" } });
    const run = deps.run;
    deps.run = (argv) => (argv[0] === "loginctl" ? Promise.reject(new Error("spawn loginctl ENOENT")) : run(argv));
    expect((await serviceOp("install", PORT, deps)).installed).toBe(true);
  });

  test("not attempted on a desktop, when already on, or when the constant is off", async () => {
    const calls: string[][] = [];
    const base = { user: "u", run: async (a: string[]) => void calls.push(a) };
    expect(await tryEnableLinger({ ...base, headless: false, lingerEnabled: () => false })).toBe(false);
    expect(await tryEnableLinger({ ...base, headless: true, lingerEnabled: () => true })).toBe(false);
    expect(await tryEnableLinger({ ...base, headless: true, lingerEnabled: () => false }, false)).toBe(false);
    expect(calls).toEqual([]);
    expect(AUTO_LINGER_HEADLESS).toBe(true);
    expect(await tryEnableLinger({ ...base, headless: true, lingerEnabled: () => false })).toBe(true);
    expect(calls).toEqual([["loginctl", "enable-linger", "u"]]);
  });
});

describe("desktop and mac plans are unchanged", () => {
  test("linux desktop install never calls loginctl and keeps the plain linger reminder", async () => {
    seedLiveBinary();
    const { deps, fake } = fakeDeps({ platform: "linux", headless: false, systemd: true, status: { code: 0, stdout: SYSTEMCTL_RUNNING, stderr: "" } });
    const s = await serviceOp("install", PORT, deps);
    expect(fake.calls.filter((c) => !c.includes(" show "))).toEqual(["systemctl --user daemon-reload", "systemctl --user enable claude-manager.service", "systemctl --user reset-failed claude-manager.service", "systemctl --user restart claude-manager.service"]);
    expect(s.message).toBe("The service runs while you are logged in. To keep it running after logout: loginctl enable-linger tester");
  });

  test("mac install never runs systemctl", async () => {
    seedLiveBinary();
    const { deps, fake } = fakeDeps({ platform: "darwin" });
    await serviceOp("install", PORT, deps);
    expect(fake.calls.every((c) => c.startsWith("launchctl ") || c.startsWith("/bin/sh -c "))).toBe(true);
    expect(fake.calls.filter((c) => c.includes("systemctl"))).toEqual([]);
    expect(darwinPlatform(501).install().post.every((s) => s.hint === undefined)).toBe(true);
  });

  test("systemctl steps carry the user-bus hint", () => {
    expect(linuxPlatform().install().pre.every((s) => s.hint === BUS_HINT)).toBe(true);
    expect(BUS_HINT).toContain("XDG_RUNTIME_DIR");
  });
});
