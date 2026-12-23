import { expect, test } from "bun:test";
import type { networkInterfaces } from "node:os";
import { completeOffer, reachableAddresses } from "../src/browser/video.stream.offer.ts";

// test-only addresses
const nic = (address: string, internal = false) => ({ address, internal }) as NonNullable<ReturnType<typeof networkInterfaces>[string]>[number];
const IFACES = {
  lo0: [nic("127.0.0.1", true), nic("::1", true)],
  utun0: [nic("fe80::1"), nic("100.100.1.2"), nic("fd7a:115c:a1e0::2")],
  en1: [nic("fe80::2"), nic("192.168.1.5"), nic("2001:db8::5"), nic("169.254.3.4")],
  bridge100: [nic("192.168.64.1")],
  docker0: [nic("172.17.0.1")],
};
const hidden = (name: string, port: number, component = 1) => `a=candidate:1 ${component} udp 2113937151 ${name}.local ${port} typ host generation 0 ufrag ab network-cost 999`;
const sdp = (...lines: string[]) => ["v=0", "m=video 9 UDP/TLS/RTP/SAVPF 96", ...lines, "a=end-of-candidates", ""].join("\r\n");
const candidates = (s: string) => s.split("\r\n").filter((l) => l.startsWith("a=candidate:")).map((l) => l.split(" "));

test("own addresses: LAN, tailnet, its IPv6, loopback; no link-local, public or virtual ones", () => {
  expect(reachableAddresses(IFACES)).toEqual(["192.168.1.5", "100.100.1.2", "fd7a:115c:a1e0::2", "127.0.0.1"]);
});

test("each hidden candidate gets every own address on its port; the original lines stay", () => {
  const offer = sdp(hidden("aaaa", 50000), hidden("bbbb", 50001, 2));
  const out = completeOffer(offer, IFACES);
  for (const line of offer.split("\r\n")) expect(out.split("\r\n")).toContain(line);
  const added = candidates(out).filter((f) => !f[4]!.endsWith(".local"));
  expect(added.map((f) => `${f[1]} ${f[4]} ${f[5]}`)).toEqual(
    ["1 50000", "2 50001"].flatMap((at) => reachableAddresses(IFACES).map((a) => `${at.split(" ")[0]} ${a} ${at.split(" ")[1]}`)),
  );
  expect(added[0]!.slice(6)).toEqual(candidates(offer)[0]!.slice(6));
  expect(new Set(added.map((f) => f[0])).size).toBe(added.length);
  expect(new Set(added.map((f) => f[3])).size).toBe(added.length);
  const priorities = added.slice(0, 4).map((f) => Number(f[3]));
  expect(priorities).toEqual([...priorities].sort((a, b) => b - a));
});

test("nothing is added for a numeric, reflexive or TCP candidate", () => {
  const offer = sdp(
    "a=candidate:1 1 udp 2113937151 192.168.1.5 50000 typ host",
    "a=candidate:2 1 udp 1677729535 aaaa.local 50000 typ srflx",
    "a=candidate:3 1 tcp 1518280447 aaaa.local 9 typ host tcptype active",
  );
  expect(completeOffer(offer, IFACES)).toBe(offer);
});

test("added lines are bounded in each media section", () => {
  const many = Array.from({ length: 10 }, (_, i) => hidden(`n${i}`, 50000 + i));
  const out = completeOffer(sdp(...many, "m=audio 9 UDP/TLS/RTP/SAVPF 111", hidden("z", 60000)), IFACES);
  expect(candidates(out).length).toBe(10 + 16 + 1 + 4);
});
