import { openPeopleDb } from "../src/people/people.db.ts";
import { addOutgoing, chatPage, markRead } from "../src/people/people.store.ts";

// The dashboard server's part in people.load.test.ts, as a process of its own: args are the app dir, the contact and how many messages.
const [dir, device, count] = [process.argv[2]!, process.argv[3]!, Number(process.argv[4])];
let slowest = 0;
for (let i = 0; i < count; i++) {
  const t = performance.now();
  const db = openPeopleDb(dir); // the server opens it per request
  addOutgoing(db, device, { text: `out ${i}`, key: `load-key-${i}` }, Date.now());
  markRead(db, device, Number.MAX_SAFE_INTEGER, Date.now());
  chatPage(db, device);
  db.close();
  slowest = Math.max(slowest, performance.now() - t);
}
console.log(Math.round(slowest));
