import { expect, test } from "bun:test";
import { CENTRAL_HINT, centralOf, centralOnlyRefusal, crossProjectRefusal, isCentral } from "../src/host/central.rules.ts";

const c = { id: "c", projectKey: "-central", cwd: "/home/.cm/central", central: true as const };
const shop = { id: "s", projectKey: "-shop", cwd: "/shop" };
const shop2 = { id: "s2", projectKey: "-shop", cwd: "/shop" };
const blog = { id: "b", projectKey: "-blog", cwd: "/blog" };
const all = [shop, c, shop2, blog];
const none = [shop, shop2, blog];

test("centralOf and isCentral find the flagged record only", () => {
  expect(centralOf(all)).toBe(c);
  expect(centralOf(none)).toBeUndefined();
  expect(isCentral("c", all)).toBe(true);
  expect(isCentral("s", all)).toBe(false);
  expect(isCentral(null, all)).toBe(false);
  expect(isCentral("c", none)).toBe(false);
});

test("crossProjectRefusal: Central, no Central, same project and a message to Central are allowed", () => {
  expect(crossProjectRefusal("c", { projectKey: "-blog" }, all)).toBeNull();
  expect(crossProjectRefusal("s", { projectKey: "-blog" }, none)).toBeNull();
  expect(crossProjectRefusal(null, { projectKey: "-blog" }, none)).toBeNull();
  expect(crossProjectRefusal("s", { projectKey: "-shop" }, all)).toBeNull();
  expect(crossProjectRefusal("s", { managerId: "s2" }, all)).toBeNull();
  expect(crossProjectRefusal("s", { managerId: "c" }, all, "message")).toBeNull();
  expect(crossProjectRefusal("s", { cwd: "/shop/sub" }, all)).toBeNull();
  expect(crossProjectRefusal("s", { managerId: "gone" }, all)).toBeNull();
});

test("crossProjectRefusal: any action on Central but a message is refused (forget, stop, unpin, start in its folder)", () => {
  expect(crossProjectRefusal("s", { managerId: "c" }, all)).toBe(CENTRAL_HINT);
  expect(crossProjectRefusal("s", { managerId: "c" }, all, "act")).toBe(CENTRAL_HINT);
  expect(crossProjectRefusal("s", { cwd: c.cwd }, all)).toBe(CENTRAL_HINT);
  expect(crossProjectRefusal("s", { projectKey: "-central" }, all)).toBe(CENTRAL_HINT);
  expect(crossProjectRefusal("c", { managerId: "c" }, all)).toBeNull(); // Central on itself
});

test("crossProjectRefusal fails closed: an agent with no id or an unknown id is refused while a Central exists", () => {
  expect(crossProjectRefusal(null, { projectKey: "-blog" }, all)).toBe(CENTRAL_HINT);
  expect(crossProjectRefusal(undefined, { managerId: "s" }, all)).toBe(CENTRAL_HINT);
  expect(crossProjectRefusal("worker-x", { projectKey: "-blog" }, all)).toBe(CENTRAL_HINT);
  expect(crossProjectRefusal("worker-x", { managerId: "c" }, all, "message")).toBeNull(); // reporting up is always open
});

test("crossProjectRefusal refuses another project by key, record or folder", () => {
  expect(crossProjectRefusal("s", { projectKey: "-blog" }, all)).toBe(CENTRAL_HINT);
  expect(crossProjectRefusal("s", { managerId: "b" }, all)).toBe(CENTRAL_HINT);
  expect(crossProjectRefusal("s", { cwd: "/blog" }, all)).toBe(CENTRAL_HINT);
  expect(crossProjectRefusal("s", { cwd: "/elsewhere" }, all)).toBe(CENTRAL_HINT);
});

test("centralOnlyRefusal: null for the owner, Central, unknown callers and with no Central; text for another manager", () => {
  expect(centralOnlyRefusal(null, all)).toBeNull();
  expect(centralOnlyRefusal("c", all)).toBeNull();
  expect(centralOnlyRefusal("worker-x", all)).toBeNull();
  expect(centralOnlyRefusal("s", none)).toBeNull();
  expect(centralOnlyRefusal("s", all)).toContain("Only Central");
});
