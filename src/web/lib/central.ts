import { centralOf } from "../../host/central.rules.ts";
import type { ManagerRecord } from "../../host/host.types.ts";
import { hashHref } from "./hash.route.ts";
import { apiJson } from "./workspace.files.ts";

// Client side of Central (T-854): find it in the managers list, open it (POST /api/central finds or starts it), and its chat link.

export const CENTRAL_API = "/api/central";

/** The Central record in a managers list, when one exists (the same rule the host uses). */
export { centralOf };

/** Finds or starts Central on this host and answers its record; owner only (an agent caller gets 403). */
export const ensureCentral = (): Promise<ManagerRecord> => apiJson<ManagerRecord>("POST", CENTRAL_API, { json: {} });

/** Central's chat in the Workspace. No root: Central belongs to no project, so the page keeps the project it shows. */
export const centralHref = (id: string): string => hashHref("/workspace", { chat: id });
