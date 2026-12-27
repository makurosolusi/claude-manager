import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { DeviceAddress } from "../src/server/gate.contracts.ts";
import type { DeviceView } from "../src/server/devices.store.ts";
import { DevicesBody } from "../src/web/components/devices.dialog.tsx";
import { PairCodeCard } from "../src/web/components/devices.pair.tsx";
import { AddDevicesFirst, BindApplied } from "../src/web/components/settings.bind.apply.tsx";
import { OpenAddress } from "../src/web/components/settings.bind.open.tsx";
import { SettingsSection } from "../src/web/components/settings.sections.tsx";
import { gatedFetch, gateTarget } from "../src/web/lib/device.gate.ts";
import { DEVICES_HREF, newDevice, pairLink } from "../src/web/lib/devices.add.ts";
import type { PageProps } from "../src/web/lib/page.props.ts";
import type { ConfigRowView, RowLock } from "../src/web/lib/settings.client.ts";

// test-only values
const TAIL: DeviceAddress = { label: "Tailscale", url: "http://100.99.1.2:5757", ready: true };
const HOME: DeviceAddress = { label: "Home or office network", url: "http://192.168.1.20:5757", ready: true };
const code = (addresses: DeviceAddress[]) => ({ code: "ABCD2345", expiresAt: "2030-01-01T10:00:00Z", addresses });
const noop = () => {};
const card = (addresses: DeviceAddress[], expired = false) => renderToStaticMarkup(<PairCodeCard pair={code(addresses)} expired={expired} onCancel={noop} />);

describe("the open page of a removed device", () => {
  const answer = (gate?: string) => async () => new Response("{}", { status: gate ? 401 : 200, headers: gate ? { "x-cm-gate": gate } : {} });

  test("the first refused call swaps the page once and no caller sees an error", async () => {
    const left: string[] = [];
    const f = gatedFetch(answer("pair"), () => "#/settings/system", (u) => void left.push(u));
    const settled = await Promise.race([Promise.any([f("/api/a"), f("/api/b")]).then(() => "settled"), Bun.sleep(20).then(() => "waiting")]);
    expect(settled).toBe("waiting");
    expect(left).toEqual(["/pair?removed=1#/settings/system"]);
  });

  test("other answers pass through, an endpoint's own 401 too", async () => {
    const left: string[] = [];
    const go = (u: string) => void left.push(u);
    expect((await gatedFetch(answer(), () => "", go)("/api/a")).status).toBe(200);
    expect((await gatedFetch(async () => new Response("", { status: 401 }), () => "", go)("/api/a")).status).toBe(401);
    expect(left).toEqual([]);
  });

  test("only a hash path is kept as the way back; a refused host loads the page that explains it", () => {
    expect(gateTarget("pair", "#//evil.example")).toBe("/pair?removed=1#//evil.example"); // a fragment stays on this origin whatever it holds
    expect(gateTarget("pair", "#c=ABCD2345")).toBe("/pair?removed=1");
    expect(gateTarget("host", "#/x")).toBe("/");
    expect(gateTarget(null, "#/x")).toBeNull();
  });
});

describe("Add a device", () => {
  test("one address: the code, the address and a QR code, no choice; what stays off over http is said once", () => {
    const html = card([TAIL]);
    for (const s of ["ABCD2345", TAIL.url, "<svg", "only over https", "Waiting for the device"]) expect(html).toContain(s);
    expect(html).toContain("lucide-clock");
    expect(html).not.toContain('type="radio"');
    expect(pairLink(TAIL, "ABCD2345")).toBe("http://100.99.1.2:5757/pair#c=ABCD2345");
  });

  test("several addresses: a labelled choice with the first one picked; nothing asks for a restart", () => {
    const html = card([TAIL, HOME, { label: "10.0.0.7", url: "http://10.0.0.7:5757", ready: false }]);
    expect(html.match(/type="radio"/g)).toHaveLength(2);
    expect(html).toMatch(/checked=""[^>]*\/><span[^>]*>Tailscale/);
    expect(html).toContain("Home or office network");
    expect(html).not.toContain("Restart the dashboard");
  });

  test("an expired code is not shown any more", () => {
    expect(card([TAIL], true)).toContain("has expired");
    expect(card([TAIL], true)).not.toContain("ABCD2345");
  });

  test("the device that is not in the list taken with the code is the new one", () => {
    const d = (id: string, name: string) => ({ id, name }) as DeviceView;
    expect(newDevice(["a"], [d("a", "Mac")])).toBeUndefined();
    expect(newDevice(["a"], [d("a", "Mac"), d("b", "Nabila's iPhone")])?.name).toBe("Nabila's iPhone");
  });

  test("no button until the server said this is the owner's computer", () => {
    expect(renderToStaticMarkup(<DevicesBody canWrite />)).not.toContain("Add a device</button>");
  });

  test("an address on this computer only is opened first; after a change the next step is adding a device", () => {
    expect(renderToStaticMarkup(<OpenAddress />)).toContain("answers on this computer only");
    expect(renderToStaticMarkup(<AddDevicesFirst />)).toContain("Other devices must be added first.");
    const html = renderToStaticMarkup(<BindApplied applied={{ answer: { urls: ["http://127.0.0.1:5757", HOME.url], confirmWithinMs: 30_000 }, state: "restarting" }} />);
    expect(html).toContain(HOME.url);
    expect(html).not.toContain("<a ");
    expect(DEVICES_HREF).toBe("#/settings/system?focus=devices");
  });
});

describe("Settings › System", () => {
  const ctx = { since: "", range: "7d", dataVersion: 0, params: new URLSearchParams() } as unknown as PageProps;
  const KEYS = ["dashboardHost", "dashboardPort", "allowedHosts", "allowedOrigins"];
  const system = (host: string, lock?: RowLock) => {
    const settings = KEYS.map((key) => ({ key, value: key === "dashboardHost" ? host : null, default: null, type: "text", allowed: "", summary: "", applies: "dashboard restart", nullable: true, ownerOnly: false, ...(lock ? { lock } : {}) }) as ConfigRowView);
    return renderToStaticMarkup(<SettingsSection id="system" ctx={ctx} write config={{ view: { settings, etag: "e", local: !lock }, error: undefined, reload: noop }} />);
  };

  test("from another device the locked fields share one line", () => {
    const html = system("0.0.0.0", "this-computer");
    expect(html.match(/on the computer that runs claude-manager, not from this device/g)).toHaveLength(1);
    expect(html).not.toContain("Change this on the computer");
    expect(html).not.toContain("Other devices must be added first");
  });

  test("on the computer, only an address others can reach asks to add devices", () => {
    expect(system("0.0.0.0")).toContain("Other devices must be added first");
    expect(system("127.0.0.1")).not.toContain("Other devices must be added first");
    expect(system("127.0.0.1")).not.toContain("not from this device");
  });
});
