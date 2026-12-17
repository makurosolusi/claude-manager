import { createHash, createHmac } from "node:crypto";
import { boxBindingText, deviceIdOf } from "../src/peers.auth.ts";
import { makeServer } from "./helpers.ts";

type Server = ReturnType<typeof makeServer>;
const b64 = (b: ArrayBuffer) => Buffer.from(b).toString("base64");
let last = 0;

/** A test device: its own Ed25519 key signs requests; the box key is only a 32-byte public value (the relay never uses it). */
export class TestDevice {
  id = "";
  signPub = "";
  boxPub = "";
  private priv!: CryptoKey;
  constructor(readonly name: string, readonly srv: Server) {}

  static async create(srv: Server, name = "dev"): Promise<TestDevice> {
    const d = new TestDevice(name, srv);
    const pair = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
    d.priv = pair.privateKey;
    d.signPub = b64(await crypto.subtle.exportKey("raw", pair.publicKey));
    d.boxPub = b64(crypto.getRandomValues(new Uint8Array(32)).buffer);
    d.id = deviceIdOf(d.signPub);
    return d;
  }

  /** A signed request; `time` and `sigOf` let a test send an old time or a wrong signature. */
  async request(method: string, path: string, body?: unknown, o: { time?: number; badSig?: boolean; abort?: AbortSignal; ip?: string } = {}): Promise<Request> {
    const text = body === undefined ? "" : JSON.stringify(body);
    last = Math.max(Date.now(), last + 1); // strictly increasing ms, so two identical requests never share a signature
    const time = String(o.time ?? last);
    const canon = `v1\n${method}\n${path}\n${time}\n${createHash("sha256").update(text).digest("hex")}`;
    const sig = b64(await crypto.subtle.sign("Ed25519", this.priv, new TextEncoder().encode(o.badSig ? canon + "x" : canon)));
    return new Request(`http://localhost${path}`, {
      method,
      headers: { "x-cm-device": this.id, "x-cm-time": time, "x-cm-sig": sig, "content-type": "application/json", ...(o.ip ? { "x-forwarded-for": o.ip } : {}) },
      body: text || undefined,
      signal: o.abort,
    });
  }

  async call(method: string, path: string, body?: unknown, o: Parameters<TestDevice["request"]>[3] = {}) {
    const res = await this.srv.app.handle(await this.request(method, path, body, o));
    return { status: res.status, body: (await res.json()) as any, res };
  }

  /** Signature binding the box key to this identity: `v1|<id>|<boxPub>`. */
  async boxSig(): Promise<string> {
    return b64(await crypto.subtle.sign("Ed25519", this.priv, new TextEncoder().encode(boxBindingText(this.id, this.boxPub))));
  }

  async register(o: Parameters<TestDevice["request"]>[3] = {}) {
    return this.call("POST", "/v1/peers/register", { signPub: this.signPub, boxPub: this.boxPub, boxSig: await this.boxSig(), name: this.name }, o);
  }

  /** Invite verifier for `secret`: sha256 hex. */
  static verifier = (secret: string) => createHash("sha256").update(secret).digest("hex");
  /** Joiner proof for an invite of `inviter` accepted by this device. */
  proof(inviter: string, secret: string): string {
    return createHmac("sha256", TestDevice.verifier(secret)).update(`v1|accept|${inviter}|${this.id}`).digest("hex");
  }
}

/** Two registered devices, linked through an invite. */
export async function linkedPair(srv: Server) {
  const a = await TestDevice.create(srv, "alpha");
  const b = await TestDevice.create(srv, "beta");
  await a.register();
  await b.register();
  const secret = "s3cret-" + Math.random().toString(36).slice(2) + "xxxx";
  await a.call("POST", "/v1/peers/invites", { secretHash: TestDevice.verifier(secret), card: "sealed-card" });
  const r = await b.call("POST", "/v1/peers/invites/accept", { inviter: a.id, proof: b.proof(a.id, secret) });
  if (r.status !== 200) throw new Error(`link failed: ${r.status}`);
  return { a, b, secret };
}

let msgN = 0;
/** A well-formed message body for `to`. */
export const msg = (to: string, ct = "Y2lwaGVydGV4dA==", id = `msg-${Date.now()}-${msgN++}`) => ({ to, id, v: 1, n: "bm9uY2Vub25jZQ==", ct });
