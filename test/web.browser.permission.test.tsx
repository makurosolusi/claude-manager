import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { DeviceNote, PermissionPrompt, SitePermissionsView } from "../src/web/components/browser.permission.tsx";

const ask = { id: "b-a-1-p1", origin: "https://meet.example.com", wants: ["camera" as const], at: 1, computer: "studio" };

test("the prompt names the site, what it wants, whose camera it is, and the three answers", () => {
  const html = renderToStaticMarkup(<PermissionPrompt session={{ id: "b-a-1", ask }} />);
  expect(html).toContain("meet.example.com wants to use the camera");
  expect(html).toContain("This is the camera of studio, the computer this browser runs on, not of the device you are looking from.");
  for (const label of ["Allow", "Allow once", "Block"]) expect(html).toContain(`>${label}</button>`);
  expect(renderToStaticMarkup(<PermissionPrompt session={{ id: "b-a-1", ask: null }} />)).toBe("");
});

test("the list shows each remembered answer with a way to change and forget it; empty and error say so", () => {
  const view = (items: Parameters<typeof SitePermissionsView>[0]["items"], error: string | null = null) =>
    renderToStaticMarkup(<SitePermissionsView profile="work" items={items} error={error} busy={false} onChange={() => {}} />);
  const html = view([{ origin: "https://meet.example.com", name: "camera", setting: "allow" }, { origin: "https://b.example", name: "microphone", setting: "block" }]);
  expect(html).toContain("camera: allowed");
  expect(html).toContain('aria-label="Block camera for meet.example.com"');
  expect(html).toContain('aria-label="Allow microphone for b.example"');
  expect(html).toContain('aria-label="Forget microphone for b.example"');
  expect(view([])).toContain("Nothing remembered yet");
  expect(view(null, "the server said no")).toContain("the server said no");
});

test("the note about the computer's own refusal shows only when there is one", () => {
  expect(renderToStaticMarkup(<DeviceNote note="macOS has not allowed Chrome" />)).toContain("macOS has not allowed Chrome");
  expect(renderToStaticMarkup(<DeviceNote note={null} />)).toBe("");
});
