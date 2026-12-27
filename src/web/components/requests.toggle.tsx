import { hashHref } from "@/lib/hash.route.ts";
import { closeHref } from "@/lib/tasks.route.ts";
import { words } from "../../lang/lang.ts";

export const REQUESTS_REGION_ID = "workspace-requests";
export const REQUESTS_NAME = words({ requests: "My requests" }, { requests: "My requests" });

/** Whether the project's full page shows its requests instead of the chat (`view=requests`). */
export const requestsShown = (p: URLSearchParams): boolean => p.get("view") === "requests";

/** The header's More entry: opens the project's requests on a full page (Tasks closes); chosen again, it goes back to the same chat. */
export const requestsToggleHref = (p: URLSearchParams): string =>
  requestsShown(p) ? closeHref(p) : hashHref("/workspace", { root: p.get("root") ?? undefined, chat: p.get("chat") ?? undefined, view: "requests" });
