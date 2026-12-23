// The chat child's control channel (spec §5): requests the host sends (interrupt, stop_task) with their acks, and the
// error reply to control requests the CLI sends that the host doesn't handle.

type Json = Record<string, any>;
type Race = <T>(p: Promise<T>, ms: number) => Promise<T | "exited" | "timeout">;

/** The ack of a control request, or throws `fail(cause)` when the child exited, no ack came within `ms`, or the ack is an error. */
export function successAck(got: Json | "exited" | "timeout", ms: number, fail: (cause: string) => Error): Json {
  if (got === "exited") throw fail("the child exited");
  if (got === "timeout") throw fail(`no ack within ${ms} ms`);
  if (got.subtype === "error") throw fail(String(got.error ?? "error ack"));
  return got;
}

export class ControlChannel {
  private readonly acks = new Map<string, (response: Json) => void>();
  private seq = 0;

  /** `race` resolves with "exited" once the child is gone, or "timeout" after `ms`. */
  constructor(private readonly write: (m: Json) => void, private readonly race: Race) {}

  /**
   * Sends one control_request; resolves with its response, "exited" or "timeout". A failed write throws. `late` gets a response that
   * comes after the timeout, for a request whose answer still matters then.
   */
  async request(name: string, request: Json, ms: number, late?: (response: Json) => void): Promise<Json | "exited" | "timeout"> {
    const id = `cm-${name}-${++this.seq}`;
    const acked = new Promise<Json>((r) => this.acks.set(id, r));
    let waits = false;
    try {
      this.write({ type: "control_request", request_id: id, request });
      const got = await this.race(acked, ms);
      waits = got === "timeout" && !!late;
      if (waits) void acked.then((r) => (this.acks.delete(id), late!(r)));
      return got;
    } finally {
      if (!waits) this.acks.delete(id);
    }
  }

  /**
   * One stdout line: a control_response resolves its waiter (and is still mapped by the caller); a control_request gets
   * an error reply so the CLI never waits on us. True when the line is consumed.
   */
  handle(m: Json, canReply: boolean): boolean {
    if (m.type === "control_response") this.acks.get(String(m.response?.request_id))?.(m.response ?? {});
    if (m.type !== "control_request" || !canReply) return false;
    const error = `claude-manager does not handle control request ${String(m.request?.subtype)}`;
    this.write({ type: "control_response", response: { subtype: "error", request_id: m.request_id, error } });
    return true;
  }
}
