import { clearOrders, listOrders } from "../policy/policy.orders.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";

const USAGE = `Usage: claude-manager orders [list [--json] | clear]

  orders [list] [--json]   Active owner orders: what you told a session to do (push, control)
  orders clear             Revoke every order now

An order is written when you type an explicit command such as "push dan buat release" in a session. Until that
session ends (or you revoke it) that session (main and its workers) gets that capability without asking; an owner Deny still wins.`;

const clock = (iso: string) => new Date(iso).toTimeString().slice(0, 5);

export const ordersCommand: Command = {
  name: "orders",
  summary: "Owner orders typed in chat (push, control): list or revoke",
  usage: USAGE,
  async run(args) {
    const [sub, ...rest] = args[0] === undefined || args[0] === "--json" ? ["list", ...args] : args;
    if (sub === "list" && rest.every((a) => a === "--json")) {
      const orders = listOrders();
      if (rest.length) return console.log(JSON.stringify({ orders }, null, 2)), 0;
      if (!orders.length) return console.log("No active owner orders."), 0;
      for (const { session, order } of orders) console.log(`${order.caps.join(", ")} since ${clock(order.at)}, until this session ends or you revoke it (session ${session.slice(0, 8)})`);
      return 0;
    }
    if (sub === "clear" && !rest.length) {
      const n = clearOrders();
      console.log(n ? `Revoked ${n} owner order(s).` : "No active owner orders; nothing revoked.");
      return 0;
    }
    throw usageError("orders", `unknown arguments "${args.join(" ")}"`, USAGE);
  },
};
