// Child process for the registry test: `bun session.writer.ts <id> beat|control` hammers one session file;
// `bun session.writer.ts <caller> claim <cap>` claims one session under a cap and prints its id, or "none".
import { setControl } from "../../src/browser/browser.control.ts";
import { claimSession, updateSession } from "../../src/browser/browser.registry.ts";

const [id = "", role = "", cap = ""] = process.argv.slice(2);
const N = 300;
const TAKE_AT = 100;
if (role === "claim") {
  const rec = claimSession(id, (i) => ({
    id: i, owner: { callerId: id, agent: "agent", task: "" }, profile: "admin", clone: null, streamPort: null, daemonPid: null,
    createdAt: 1, lastBeat: 1, lastAction: "open", url: "example.com/", control: "agent", attention: null, headed: false,
  }), Number(cap));
  console.log(rec?.id ?? "none");
} else {
  for (let i = 0; i < N; i++) {
    if (role === "beat") updateSession(id, (r) => void (r.lastAction = String(i)));
    else {
      updateSession(id, (r) => void (r.attention = String(i)));
      if (i === TAKE_AT) await setControl(id, "owner", "writer-test"); // the beat writer keeps going after this
    }
  }
}
